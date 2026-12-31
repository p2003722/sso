package service

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/netutil"

	"gorm.io/gorm"
)

// PayGate 支付订单查询相关的系统设置键（秘钥以 ENC: 前缀密文存储）。
const (
	SettingPayGateEnabled = "paygate_enabled"
	SettingPayGateBaseURL = "paygate_base_url"
	SettingPayGateSecret  = "paygate_query_secret"

	// PayGateSSOAppID 与 PayGate 内部中间件 secure.SSOQueryAppID 保持一致。
	PayGateSSOAppID = "sso-portal"
)

var validOrderNoPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// PayGateRuntimeConfig 解析后的运行时连接配置（DB 优先，env 回落）。
type PayGateRuntimeConfig struct {
	Enabled bool
	BaseURL string
	Secret  string
}

// Complete 判断是否具备向 PayGate 发起签名查询的最小配置。
func (c PayGateRuntimeConfig) Complete() bool {
	return c.Enabled && c.BaseURL != "" && c.Secret != ""
}

// PayGateStatus 对终端用户公开的支付订单功能可用状态（绝不泄露 base_url 或密钥）。
type PayGateStatus struct {
	Enabled    bool `json:"enabled"`
	Configured bool `json:"configured"`
}

// UserOrderQuery 用户订单查询过滤条件。
type UserOrderQuery struct {
	Page     int
	PageSize int
	Status   string
	AppID    string
}

// UserOrder 面向前端返回的用户支付订单 DTO（对齐 PayGate UserOrderDTO）。
type UserOrder struct {
	OrderNo          string  `json:"order_no"`
	MerchantOrderNo  string  `json:"merchant_order_no"`
	AppID            string  `json:"app_id"`
	AppName          string  `json:"app_name"`
	AppLogoURL       string  `json:"app_logo_url,omitempty"`
	Subject          string  `json:"subject"`
	Description      string  `json:"description,omitempty"`
	Amount           int64   `json:"amount"`
	Currency         string  `json:"currency"`
	Status           string  `json:"status"`
	Channel          *string `json:"channel"`
	Scene            string  `json:"scene"`
	TransactionID    string  `json:"transaction_id,omitempty"`
	RefundedAmount   int64   `json:"refunded_amount"`
	RefundingAmount  int64   `json:"refunding_amount,omitempty"`
	RefundStatus     string  `json:"refund_status,omitempty"`
	ExpireAt         string  `json:"expire_at"`
	PaidAt           *string `json:"paid_at"`
	ClosedAt         *string `json:"closed_at"`
	CreatedAt        string  `json:"created_at"`
	CanContinuePay   bool    `json:"can_continue_pay"`
	CashierToken     string  `json:"cashier_token,omitempty"`
	CashierURL       string  `json:"cashier_url,omitempty"`
	MerchantOrderURL string  `json:"merchant_order_url,omitempty"`
}

// UserRefund 面向前端返回的用户退款记录 DTO（对齐 PayGate UserRefundDTO）。
type UserRefund struct {
	RefundNo    string  `json:"refund_no"`
	Amount      int64   `json:"amount"`
	Reason      string  `json:"reason"`
	Status      string  `json:"status"`
	Source      string  `json:"source"`
	CreatedAt   string  `json:"created_at"`
	SucceededAt *string `json:"succeeded_at"`
}

// UserOrderListResponse 订单分页列表响应。
type UserOrderListResponse struct {
	Items    []UserOrder `json:"items"`
	Total    int64       `json:"total"`
	Page     int         `json:"page"`
	PageSize int         `json:"page_size"`
}

// UserOrderDetailResponse 单笔订单详情响应。
type UserOrderDetailResponse struct {
	Order   UserOrder    `json:"order"`
	Refunds []UserRefund `json:"refunds"`
}

// PayGateError 封装代理调用错误与对应 HTTP 状态码。
type PayGateError struct {
	Status  int
	Code    string
	Message string
}

func (e *PayGateError) Error() string {
	return e.Message
}

// PayGateService 负责以服务端 HMAC-SHA256 签名代理查询 PayGate 用户订单记录。
// 仅依赖 Go 标准库，禁用自动重定向防止签名头随 302 泄露至外部域名。
type PayGateService struct {
	db      *gorm.DB
	cfg     *config.Config
	httpCli *http.Client
}

// NewPayGateService 创建 PayGate 代理服务实例（复用韧性 HTTP 客户端并禁用重定向防止签名泄露）。
func NewPayGateService(db *gorm.DB, cfg *config.Config) *PayGateService {
	cli := netutil.NewResilientHTTPClient(10 * time.Second)
	cli.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return &PayGateService{
		db:      db,
		cfg:     cfg,
		httpCli: cli,
	}
}

// LoadConfig 实时读取系统设置（DB 优先，空值回落 env），支持管理后台热更新。
func (s *PayGateService) LoadConfig() PayGateRuntimeConfig {
	envEnabled := "false"
	if s.cfg.PayGate.Enabled {
		envEnabled = "true"
	}
	enabledRaw := database.GetSetting(s.db, SettingPayGateEnabled, envEnabled)
	baseURL := strings.TrimRight(strings.TrimSpace(database.GetSetting(s.db, SettingPayGateBaseURL, s.cfg.PayGate.BaseURL)), "/")
	rawSecret := database.GetSetting(s.db, SettingPayGateSecret, "")
	secret := s.cfg.PayGate.QuerySecret
	if rawSecret != "" {
		secret = strings.TrimSpace(DecryptSecretWithKey(s.cfg.EncryptionKey, rawSecret))
	}
	return PayGateRuntimeConfig{
		Enabled: strings.EqualFold(enabledRaw, "true") || enabledRaw == "1",
		BaseURL: baseURL,
		Secret:  secret,
	}
}

// Status 返回当前实例的支付订单查询功能状态（不暴露敏感配置）。
func (s *PayGateService) Status() PayGateStatus {
	c := s.LoadConfig()
	return PayGateStatus{
		Enabled:    c.Enabled,
		Configured: c.Complete(),
	}
}

// buildPayGateSortedQuery 按 PayGate 签名规范对解码后的 query 参数以键名 ASCII 升序拼接。
func buildPayGateSortedQuery(q url.Values) string {
	if len(q) == 0 {
		return ""
	}
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		for _, v := range q[k] {
			parts = append(parts, k+"="+v)
		}
	}
	return strings.Join(parts, "&")
}

// SignPayGateRequest 按 PayGate 7 段规范计算服务端请求签名：
// timestamp|nonce|sso-portal|METHOD|pathname|sortedQuery|bodyHash
func SignPayGateRequest(secret, timestamp, nonce, method, pathname string, query url.Values, rawBody []byte) (signature, bodyHash string) {
	if len(rawBody) > 0 {
		sum := sha256.Sum256(rawBody)
		bodyHash = hex.EncodeToString(sum[:])
	}
	payload := strings.Join([]string{
		timestamp,
		nonce,
		PayGateSSOAppID,
		strings.ToUpper(method),
		pathname,
		buildPayGateSortedQuery(query),
		bodyHash,
	}, "|")
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil)), bodyHash
}

func randomNonceHex(nBytes int) (string, error) {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func isValidPayGateBaseURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

func isValidOrderStatus(st string) bool {
	switch st {
	case "pending", "paid", "closed", "partially_refunded", "refunded":
		return true
	default:
		return false
	}
}

func (s *PayGateService) signedGet(ctx context.Context, pathname string, query url.Values, dst any) error {
	cfg := s.LoadConfig()
	if !cfg.Complete() || !isValidPayGateBaseURL(cfg.BaseURL) {
		return &PayGateError{
			Status:  http.StatusServiceUnavailable,
			Code:    "PAYGATE_NOT_CONFIGURED",
			Message: "支付订单中心暂未启用",
		}
	}

	u, err := url.Parse(cfg.BaseURL + pathname)
	if err != nil {
		return &PayGateError{
			Status:  http.StatusServiceUnavailable,
			Code:    "PAYGATE_NOT_CONFIGURED",
			Message: "支付网关地址配置无效",
		}
	}
	if len(query) > 0 {
		u.RawQuery = query.Encode()
	}

	nonce, err := randomNonceHex(12) // 24 位 hex >= 16 位
	if err != nil {
		return &PayGateError{
			Status:  http.StatusInternalServerError,
			Code:    "INTERNAL_ERROR",
			Message: "生成请求随机数失败",
		}
	}
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	sig, _ := SignPayGateRequest(cfg.Secret, ts, nonce, http.MethodGet, u.Path, u.Query(), nil)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return &PayGateError{
			Status:  http.StatusInternalServerError,
			Code:    "INTERNAL_ERROR",
			Message: "构造支付网关请求失败",
		}
	}
	req.Header.Set("X-Timestamp", ts)
	req.Header.Set("X-Nonce", nonce)
	req.Header.Set("X-Signature", sig)

	resp, err := s.httpCli.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return &PayGateError{
				Status:  http.StatusGatewayTimeout,
				Code:    "PAYGATE_TIMEOUT",
				Message: "查询支付网关超时，请稍后重试",
			}
		}
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return &PayGateError{
				Status:  http.StatusGatewayTimeout,
				Code:    "PAYGATE_TIMEOUT",
				Message: "查询支付网关超时，请稍后重试",
			}
		}
		log.Printf("[PAYGATE] 连接支付网关失败: %v", err)
		return &PayGateError{
			Status:  http.StatusBadGateway,
			Code:    "PAYGATE_UNREACHABLE",
			Message: "暂时无法连接支付网关，请稍后重试",
		}
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return &PayGateError{
			Status:  http.StatusBadGateway,
			Code:    "PAYGATE_BAD_RESPONSE",
			Message: "读取支付网关响应失败",
		}
	}

	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return &PayGateError{
			Status:  http.StatusBadGateway,
			Code:    "PAYGATE_REDIRECT_BLOCKED",
			Message: "支付网关地址返回异常重定向，已拒绝跟随",
		}
	}
	if resp.StatusCode >= 400 {
		var errWrap struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(body, &errWrap)
		switch resp.StatusCode {
		case http.StatusNotFound:
			return &PayGateError{
				Status:  http.StatusNotFound,
				Code:    "ORDER_NOT_FOUND",
				Message: "订单不存在",
			}
		case http.StatusBadRequest:
			msg := errWrap.Error.Message
			if msg == "" {
				msg = "订单查询参数非法"
			}
			return &PayGateError{
				Status:  http.StatusBadRequest,
				Code:    "VALIDATION",
				Message: msg,
			}
		case http.StatusUnauthorized:
			log.Printf("[PAYGATE] 上游返回 401（请检查签名密钥或服务器时钟同步）")
			return &PayGateError{
				Status:  http.StatusBadGateway,
				Code:    "PAYGATE_AUTH_FAILED",
				Message: "支付网关鉴权失败，请联系管理员检查配置",
			}
		case http.StatusTooManyRequests:
			return &PayGateError{
				Status:  http.StatusTooManyRequests,
				Code:    "PAYGATE_RATE_LIMITED",
				Message: "订单查询过于频繁，请稍后重试",
			}
		case http.StatusServiceUnavailable:
			return &PayGateError{
				Status:  http.StatusServiceUnavailable,
				Code:    "PAYGATE_NOT_CONFIGURED",
				Message: "支付订单查询服务暂未启用",
			}
		default:
			return &PayGateError{
				Status:  http.StatusBadGateway,
				Code:    "PAYGATE_UPSTREAM_ERROR",
				Message: "支付网关查询失败，请稍后重试",
			}
		}
	}

	if err := json.Unmarshal(body, dst); err != nil {
		return &PayGateError{
			Status:  http.StatusBadGateway,
			Code:    "PAYGATE_BAD_RESPONSE",
			Message: "解析支付网关响应失败",
		}
	}
	return nil
}

// ListUserOrders 按登录用户 ID（buyer_sub）分页查询订单记录。
func (s *PayGateService) ListUserOrders(ctx context.Context, buyerSub string, params UserOrderQuery) (*UserOrderListResponse, error) {
	buyerSub = strings.TrimSpace(buyerSub)
	if buyerSub == "" {
		return nil, &PayGateError{
			Status:  http.StatusUnauthorized,
			Code:    "UNAUTHORIZED",
			Message: "未授权或会话已过期",
		}
	}

	page := params.Page
	if page < 1 {
		page = 1
	}
	pageSize := params.PageSize
	if pageSize <= 0 {
		pageSize = 20
	} else if pageSize > 50 {
		pageSize = 50
	}

	q := url.Values{
		"buyer_sub": {buyerSub},
		"page":      {strconv.Itoa(page)},
		"page_size": {strconv.Itoa(pageSize)},
	}
	if st := strings.TrimSpace(params.Status); st != "" {
		if !isValidOrderStatus(st) {
			return nil, &PayGateError{
				Status:  http.StatusBadRequest,
				Code:    "VALIDATION",
				Message: "非法的订单状态筛选参数",
			}
		}
		q.Set("status", st)
	}
	if appID := strings.TrimSpace(params.AppID); appID != "" {
		if len(appID) > 64 {
			return nil, &PayGateError{
				Status:  http.StatusBadRequest,
				Code:    "VALIDATION",
				Message: "非法的 app_id 筛选参数",
			}
		}
		q.Set("app_id", appID)
	}

	var out UserOrderListResponse
	if err := s.signedGet(ctx, "/api/internal/sso/orders", q, &out); err != nil {
		return nil, err
	}
	if out.Items == nil {
		out.Items = []UserOrder{}
	}
	return &out, nil
}

// GetUserOrder 查询指定用户归属的单笔订单详情与退款记录。
func (s *PayGateService) GetUserOrder(ctx context.Context, buyerSub, orderNo string) (*UserOrderDetailResponse, error) {
	buyerSub = strings.TrimSpace(buyerSub)
	if buyerSub == "" {
		return nil, &PayGateError{
			Status:  http.StatusUnauthorized,
			Code:    "UNAUTHORIZED",
			Message: "未授权或会话已过期",
		}
	}
	orderNo = strings.TrimSpace(orderNo)
	if !validOrderNoPattern.MatchString(orderNo) {
		return nil, &PayGateError{
			Status:  http.StatusBadRequest,
			Code:    "VALIDATION",
			Message: "订单号格式非法",
		}
	}

	q := url.Values{
		"buyer_sub": {buyerSub},
	}
	var out UserOrderDetailResponse
	if err := s.signedGet(ctx, "/api/internal/sso/orders/"+url.PathEscape(orderNo), q, &out); err != nil {
		return nil, err
	}
	if out.Refunds == nil {
		out.Refunds = []UserRefund{}
	}
	return &out, nil
}
