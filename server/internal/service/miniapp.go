package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/crypto"
	"sso-server/internal/database"
	"sso-server/internal/netutil"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 微信小程序服务端接口相关错误。
var (
	// ErrMiniAppNotConfigured 表示应用与全局设置均未配置小程序凭据。
	ErrMiniAppNotConfigured = errors.New("该应用尚未配置微信小程序凭据 (AppID / AppSecret)，请先在管理后台完成配置")
	// ErrMiniAppCodeInvalid 表示微信返回 code 无效或已过期。
	ErrMiniAppCodeInvalid = errors.New("code 无效或已过期，请重新发起授权")
	// ErrMiniAppRefererUnknown 表示 Referer 中的发起小程序未登记在该应用下。
	ErrMiniAppRefererUnknown = errors.New("Referer 发起的小程序未登记在该应用下，请先在管理后台添加")
)

// 全局兜底凭据的系统设置键名。
const (
	SettingMiniAppID     = "wechat_miniapp_app_id"
	SettingMiniAppSecret = "wechat_miniapp_app_secret"
	// SettingMiniAppAPIBase 允许覆盖微信 API 基地址（主要用于测试与私有代理）。
	SettingMiniAppAPIBase = "wechat_miniapp_api_base"
)

// 加密存储前缀，与 README 中约定的敏感配置格式保持一致。
const encryptedPrefix = "ENC:"

const defaultWechatAPIBase = "https://api.weixin.qq.com"

// WxCredentials 是一次微信接口调用所需的小程序凭据。
type WxCredentials struct {
	AppID     string
	AppSecret string
	// Source 标记凭据来源，便于排障：app（应用级）或 global（全局兜底）。
	Source string
}

// WxSession 是 jscode2session 的解析结果。
// 只保留 unionid：身份判定唯一标识，openid 不参与任何逻辑。
type WxSession struct {
	UnionID    string `json:"unionid"`
	SessionKey string `json:"session_key"`
}

// cachedWxToken 缓存微信 access_token，避免每次调用都请求 stable_token。
type cachedWxToken struct {
	token     string
	expiresAt time.Time
}

// MiniAppService 封装微信小程序的服务端 API 调用与凭据管理。
type MiniAppService struct {
	db         *gorm.DB
	cfg        *config.Config
	httpClient *http.Client

	mu         sync.RWMutex
	tokenCache map[string]cachedWxToken
}

// NewMiniAppService 创建 MiniAppService。
func NewMiniAppService(db *gorm.DB, cfg *config.Config) *MiniAppService {
	return &MiniAppService{
		db:         db,
		cfg:        cfg,
		httpClient: netutil.NewResilientHTTPClient(10 * time.Second),
		tokenCache: make(map[string]cachedWxToken),
	}
}

// SetHTTPClient 允许测试注入自定义 HTTP 客户端。
func (s *MiniAppService) SetHTTPClient(c *http.Client) {
	if c != nil {
		s.httpClient = c
	}
}

// apiBase 返回微信 API 基地址（可通过系统设置覆盖）。
func (s *MiniAppService) apiBase() string {
	base := strings.TrimRight(database.GetSetting(s.db, SettingMiniAppAPIBase, defaultWechatAPIBase), "/")
	if base == "" {
		base = defaultWechatAPIBase
	}
	return base
}

// EncryptSecretWithKey 使用 AES-256-GCM 加密敏感字符串，输出带 ENC: 前缀的密文。
// key 为空（未配置 ENCRYPTION_KEY）或 plaintext 为空时原样返回明文。
func EncryptSecretWithKey(key []byte, plaintext string) string {
	plaintext = strings.TrimSpace(plaintext)
	if plaintext == "" || len(key) == 0 {
		return plaintext
	}
	enc, err := crypto.Encrypt(plaintext, key)
	if err != nil {
		log.Printf("[MINIAPP] 加密 AppSecret 失败，降级为明文存储: %v", err)
		return plaintext
	}
	return encryptedPrefix + enc
}

// DecryptSecretWithKey 解密 ENC: 前缀密文；非密文原样返回。
func DecryptSecretWithKey(key []byte, stored string) string {
	stored = strings.TrimSpace(stored)
	if !strings.HasPrefix(stored, encryptedPrefix) {
		return stored
	}
	if len(key) == 0 {
		log.Printf("[MINIAPP] 检测到加密的小程序 AppSecret，但未配置 ENCRYPTION_KEY，无法解密")
		return ""
	}
	plain, err := crypto.Decrypt(strings.TrimPrefix(stored, encryptedPrefix), key)
	if err != nil {
		log.Printf("[MINIAPP] 解密小程序 AppSecret 失败: %v", err)
		return ""
	}
	return plain
}

// EncryptSecret 使用服务配置的密钥加密小程序 AppSecret。
func (s *MiniAppService) EncryptSecret(plaintext string) string {
	if s.cfg == nil {
		return strings.TrimSpace(plaintext)
	}
	return EncryptSecretWithKey(s.cfg.EncryptionKey, plaintext)
}

// DecryptSecret 解密以 ENC: 前缀存储的 AppSecret。
func (s *MiniAppService) DecryptSecret(stored string) string {
	if s.cfg == nil {
		return strings.TrimSpace(stored)
	}
	return DecryptSecretWithKey(s.cfg.EncryptionKey, stored)
}

// IsEncrypted 报告存储值是否为密文。
func IsEncryptedSecret(stored string) bool {
	return strings.HasPrefix(strings.TrimSpace(stored), encryptedPrefix)
}

// wxMiniAppRefererHost 为微信客户端（小程序 page-frame）Referer 的固定域。
const wxMiniAppRefererHost = "servicewechat.com"

// wxAppIDPattern 为小程序 appid 格式：wx + 16 位十六进制。
var wxAppIDPattern = regexp.MustCompile(`^wx[0-9a-f]{16}$`)

// ParseMiniAppRefererAppID 从微信客户端 Referer 解析发起小程序的 appid，形态：
// https://servicewechat.com/{appid}/{version|devtools}/page-frame.html
// 域或 appid 格式不符返回空串（视为无小程序标识，走默认凭据）。
func ParseMiniAppRefererAppID(referer string) string {
	u, err := url.Parse(strings.TrimSpace(referer))
	if err != nil || u.Host != wxMiniAppRefererHost {
		return ""
	}
	seg := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(seg) == 0 || !wxAppIDPattern.MatchString(seg[0]) {
		return ""
	}
	return seg[0]
}

// ResolveCredentials 按「Referer 匹配 → 默认条目 → 全局兜底」顺序解析小程序凭据。
// referer 为微信客户端 Referer 时以其 appid 严格匹配应用的多小程序列表，
// 不匹配立即报错（code 与 appid 必须同源，逐条试只会产生误导错误）；
// 无 referer（调试、非微信渠道）取最早创建的条目为默认。
func (s *MiniAppService) ResolveCredentials(clientID string, referer string) (*database.Application, WxCredentials, error) {
	app, err := s.oauthApp(clientID)
	if err != nil {
		return nil, WxCredentials{}, err
	}

	var rows []database.ApplicationMiniapp
	if err := s.db.Where("app_id = ?", app.ID).Order("created_at ASC").Find(&rows).Error; err != nil {
		return nil, WxCredentials{}, err
	}

	if refID := ParseMiniAppRefererAppID(referer); refID != "" {
		for _, row := range rows {
			if row.WxAppID == refID {
				return app, WxCredentials{AppID: row.WxAppID, AppSecret: s.DecryptSecret(row.WxSecret), Source: "app:" + refID}, nil
			}
		}
		return app, WxCredentials{}, fmt.Errorf("%w：%s", ErrMiniAppRefererUnknown, refID)
	}

	if len(rows) > 0 {
		if secret := s.DecryptSecret(rows[0].WxSecret); secret != "" {
			return app, WxCredentials{AppID: rows[0].WxAppID, AppSecret: secret, Source: "app"}, nil
		}
	}

	globalID := strings.TrimSpace(database.GetSetting(s.db, SettingMiniAppID, ""))
	globalSecret := s.DecryptSecret(database.GetSetting(s.db, SettingMiniAppSecret, ""))
	if globalID != "" && globalSecret != "" {
		return app, WxCredentials{AppID: globalID, AppSecret: globalSecret, Source: "global"}, nil
	}
	return app, WxCredentials{}, ErrMiniAppNotConfigured
}

// ListMiniapps 返回应用的多小程序凭据条目（创建序）。
func (s *MiniAppService) ListMiniapps(appID string) ([]database.ApplicationMiniapp, error) {
	var rows []database.ApplicationMiniapp
	if err := s.db.Where("app_id = ?", appID).Order("created_at ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// MiniAppInput 管理端提交的一条小程序凭据：ID 非空为更新已有条目
// （WxSecret 留空表示保留原密文），ID 为空为新建（WxSecret 必填）。
type MiniAppInput struct {
	ID       string `json:"id"`
	WxAppID  string `json:"wx_app_id"`
	WxSecret string `json:"app_secret"`
	Remark   string `json:"remark"`
}

// ReplaceMiniApps 整体替换应用的小程序列表（按 id diff：更新/新建/删除）。
// 校验 appid 格式与列表内重复；跨应用唯一由 wx_app_id 唯一索引兜底。
func (s *MiniAppService) ReplaceMiniApps(appID string, items []MiniAppInput) ([]database.ApplicationMiniapp, error) {
	seen := map[string]bool{}
	for i := range items {
		items[i].WxAppID = strings.TrimSpace(items[i].WxAppID)
		items[i].Remark = strings.TrimSpace(items[i].Remark)
		if !wxAppIDPattern.MatchString(items[i].WxAppID) {
			return nil, fmt.Errorf("小程序 AppID 格式无效（应为 wx + 16 位十六进制）：%s", items[i].WxAppID)
		}
		if seen[items[i].WxAppID] {
			return nil, fmt.Errorf("列表内小程序 AppID 重复：%s", items[i].WxAppID)
		}
		seen[items[i].WxAppID] = true
	}

	err := s.db.Transaction(func(tx *gorm.DB) error {
		var current []database.ApplicationMiniapp
		if err := tx.Where("app_id = ?", appID).Find(&current).Error; err != nil {
			return err
		}
		currentByID := make(map[string]database.ApplicationMiniapp, len(current))
		for _, row := range current {
			currentByID[row.ID] = row
		}

		keep := map[string]bool{}
		for _, in := range items {
			if in.ID != "" {
				row, ok := currentByID[in.ID]
				if !ok || row.AppID != appID {
					return fmt.Errorf("小程序条目不存在：%s", in.ID)
				}
				secret := row.WxSecret
				if strings.TrimSpace(in.WxSecret) != "" {
					secret = s.EncryptSecret(in.WxSecret)
				}
				err := tx.Model(&database.ApplicationMiniapp{}).Where("id = ?", in.ID).
					Updates(map[string]interface{}{
						"wx_app_id":  in.WxAppID,
						"wx_secret":  secret,
						"remark":     in.Remark,
						"updated_at": time.Now(),
					}).Error
				if err != nil {
					return miniappDupErr(err, in.WxAppID)
				}
				keep[in.ID] = true
				continue
			}
			if strings.TrimSpace(in.WxSecret) == "" {
				return fmt.Errorf("新增小程序必须提供 AppSecret：%s", in.WxAppID)
			}
			now := time.Now()
			row := database.ApplicationMiniapp{
				ID:        uuid.NewString(),
				AppID:     appID,
				WxAppID:   in.WxAppID,
				WxSecret:  s.EncryptSecret(in.WxSecret),
				Remark:    in.Remark,
				CreatedAt: now,
				UpdatedAt: now,
			}
			if err := tx.Create(&row).Error; err != nil {
				return miniappDupErr(err, in.WxAppID)
			}
			keep[row.ID] = true
		}

		for _, row := range current {
			if keep[row.ID] {
				continue
			}
			if err := tx.Delete(&database.ApplicationMiniapp{}, "id = ?", row.ID).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.ListMiniapps(appID)
}

// miniappDupErr 把唯一索引冲突（同一小程序已挂其他应用）报为可读的重复错误。
func miniappDupErr(err error, wxAppID string) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	if strings.Contains(msg, "UNIQUE constraint failed") || strings.Contains(msg, "Duplicate entry") {
		return fmt.Errorf("小程序 %s 已挂载在其他应用下", wxAppID)
	}
	return err
}

func (s *MiniAppService) oauthApp(clientID string) (*database.Application, error) {
	var app database.Application
	if err := s.db.Where("client_id = ?", strings.TrimSpace(clientID)).First(&app).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, errors.New("应用不存在或凭据错误")
		}
		return nil, err
	}
	return &app, nil
}

// wechatError 是微信接口的通用错误响应结构。
type wechatError struct {
	ErrCode int    `json:"errcode"`
	ErrMsg  string `json:"errmsg"`
}

// Code2Session 使用 wx.login 返回的 code 换取 openid / unionid / session_key。
func (s *MiniAppService) Code2Session(ctx context.Context, creds WxCredentials, jsCode string) (*WxSession, error) {
	endpoint := s.apiBase() + "/sns/jscode2session"
	query := url.Values{}
	query.Set("appid", creds.AppID)
	query.Set("secret", creds.AppSecret)
	query.Set("js_code", strings.TrimSpace(jsCode))
	query.Set("grant_type", "authorization_code")

	body, err := s.get(ctx, endpoint+"?"+query.Encode())
	if err != nil {
		return nil, err
	}

	var result struct {
		UnionID    string `json:"unionid"`
		SessionKey string `json:"session_key"`
		wechatError
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("解析微信 jscode2session 响应失败: %w", err)
	}
	if result.ErrCode != 0 {
		return nil, wxError("jscode2session", result.ErrCode, result.ErrMsg)
	}
	// 身份判定只用 unionid：小程序未绑定微信开放平台时微信不下发 unionid，
	// 此时直接报明确的配置错误，绝不静默降级 openid 建出日后要迁移的账号。
	if result.UnionID == "" {
		return nil, fmt.Errorf("微信未返回 unionid：该小程序尚未绑定微信开放平台账号，请在开放平台管理平台完成绑定后重试")
	}

	return &WxSession{
		UnionID:    result.UnionID,
		SessionKey: result.SessionKey,
	}, nil
}

// GetPhoneNumber 使用小程序 button open-type="getPhoneNumber" 返回的动态 code 换取手机号。
func (s *MiniAppService) GetPhoneNumber(ctx context.Context, creds WxCredentials, phoneCode string) (string, error) {
	accessToken, err := s.GetAccessToken(ctx, creds)
	if err != nil {
		return "", err
	}

	endpoint := fmt.Sprintf("%s/wxa/business/getuserphonenumber?access_token=%s", s.apiBase(), url.QueryEscape(accessToken))
	payload, _ := json.Marshal(map[string]string{"code": strings.TrimSpace(phoneCode)})

	body, err := s.post(ctx, endpoint, payload)
	if err != nil {
		return "", err
	}

	var result struct {
		wechatError
		PhoneInfo struct {
			PhoneNumber     string `json:"phoneNumber"`
			PurePhoneNumber string `json:"purePhoneNumber"`
			CountryCode     string `json:"countryCode"`
		} `json:"phone_info"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return "", fmt.Errorf("解析微信手机号响应失败: %w", err)
	}
	if result.ErrCode != 0 {
		// 40001/42001 表示 access_token 失效，清缓存后由调用方重试一次。
		if result.ErrCode == 40001 || result.ErrCode == 42001 {
			s.invalidateToken(creds.AppID)
		}
		return "", wxError("getuserphonenumber", result.ErrCode, result.ErrMsg)
	}

	phone := strings.TrimSpace(result.PhoneInfo.PurePhoneNumber)
	if phone == "" {
		phone = strings.TrimSpace(result.PhoneInfo.PhoneNumber)
	}
	if phone == "" {
		return "", errors.New("微信接口未返回有效手机号")
	}
	return phone, nil
}

// GetAccessToken 获取（并缓存）小程序全局 access_token，优先使用 stable_token 接口。
func (s *MiniAppService) GetAccessToken(ctx context.Context, creds WxCredentials) (string, error) {
	if cached, ok := s.readCachedToken(creds.AppID); ok {
		return cached, nil
	}

	// 1. 稳定版接口（推荐，不会互相挤掉）
	stablePayload, _ := json.Marshal(map[string]string{
		"grant_type": "client_credential",
		"appid":      creds.AppID,
		"secret":     creds.AppSecret,
	})
	if body, err := s.post(ctx, s.apiBase()+"/cgi-bin/stable_token", stablePayload); err == nil {
		var result struct {
			AccessToken string `json:"access_token"`
			ExpiresIn   int    `json:"expires_in"`
			wechatError
		}
		if json.Unmarshal(body, &result) == nil && result.AccessToken != "" {
			s.writeCachedToken(creds.AppID, result.AccessToken, result.ExpiresIn)
			return result.AccessToken, nil
		}
	}

	// 2. 降级到传统 token 接口
	query := url.Values{}
	query.Set("grant_type", "client_credential")
	query.Set("appid", creds.AppID)
	query.Set("secret", creds.AppSecret)

	body, err := s.get(ctx, s.apiBase()+"/cgi-bin/token?"+query.Encode())
	if err != nil {
		return "", err
	}

	var result struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
		wechatError
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return "", fmt.Errorf("解析微信 token 响应失败: %w", err)
	}
	if result.ErrCode != 0 || result.AccessToken == "" {
		return "", wxError("token", result.ErrCode, result.ErrMsg)
	}

	s.writeCachedToken(creds.AppID, result.AccessToken, result.ExpiresIn)
	return result.AccessToken, nil
}

func (s *MiniAppService) readCachedToken(appID string) (string, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	cached, ok := s.tokenCache[appID]
	if !ok || time.Now().After(cached.expiresAt) {
		return "", false
	}
	return cached.token, true
}

func (s *MiniAppService) writeCachedToken(appID, token string, expiresIn int) {
	if expiresIn <= 0 {
		expiresIn = 7200
	}
	// 提前 5 分钟过期，避免边界失效。
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tokenCache[appID] = cachedWxToken{
		token:     token,
		expiresAt: time.Now().Add(time.Duration(expiresIn-300) * time.Second),
	}
}

func (s *MiniAppService) invalidateToken(appID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.tokenCache, appID)
}

// wxError 将微信错误码转换为对用户友好的中文错误。
func wxError(stage string, code int, msg string) error {
	friendly := msg
	switch code {
	case 40029, 40163:
		friendly = "code 无效或已过期，请重新发起授权"
	case 40013:
		friendly = "小程序 AppID 无效，请检查管理后台配置"
	case 40125, 40243:
		friendly = "小程序 AppSecret 无效，请检查管理后台配置"
	case 40001, 42001:
		friendly = "微信接口凭据已过期，请重试"
	case 45011:
		friendly = "微信接口调用过于频繁，请稍后再试"
	case -1:
		friendly = "微信系统繁忙，请稍后再试"
	}
	if friendly == "" {
		friendly = "微信接口调用失败"
	}
	log.Printf("[MINIAPP] %s 失败 (%d): %s", stage, code, msg)
	return fmt.Errorf("%s (%d)", friendly, code)
}

func (s *MiniAppService) get(ctx context.Context, endpoint string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	return s.do(req)
}

func (s *MiniAppService) post(ctx context.Context, endpoint string, payload []byte) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	return s.do(req)
}

func (s *MiniAppService) do(req *http.Request) ([]byte, error) {
	resp, err := s.httpClient.Do(req)
	if err != nil {
		// Go 的网络错误会带上完整 URL，而 jscode2session / token 的 URL 中含 AppSecret，
		// 因此只在服务端日志中记录（且做脱敏），对外统一返回不含敏感信息的错误。
		log.Printf("[MINIAPP] 请求微信接口失败: %s", redactSecrets(err.Error()))
		return nil, errors.New("请求微信接口网络错误，请检查服务器出网策略")
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		log.Printf("[MINIAPP] 读取微信接口响应失败: %s", redactSecrets(err.Error()))
		return nil, errors.New("读取微信接口响应失败")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("微信接口返回异常状态码 %d", resp.StatusCode)
	}
	return body, nil
}

// secretQueryKeys 是 URL / 报文中需要脱敏的敏感查询参数名。
var secretQueryKeys = []string{"secret", "appsecret", "access_token", "session_key"}

// redactSecrets 将字符串中的敏感查询参数值替换为 ***，用于安全地写日志。
// 使用游标单向扫描，保证空值（如 secret=&x=1）与已脱敏内容都不会造成重复匹配。
func redactSecrets(raw string) string {
	for _, key := range secretQueryKeys {
		for _, sep := range []string{key + "=", key + "%3D"} {
			cursor := 0
			for {
				idx := strings.Index(raw[cursor:], sep)
				if idx < 0 {
					break
				}
				idx += cursor
				valueStart := idx + len(sep)
				valueEnd := valueStart
				for valueEnd < len(raw) && raw[valueEnd] != '&' && raw[valueEnd] != '"' && raw[valueEnd] != ' ' {
					valueEnd++
				}
				raw = raw[:valueStart] + "***" + raw[valueEnd:]
				cursor = valueStart + len("***")
			}
		}
	}
	return raw
}
