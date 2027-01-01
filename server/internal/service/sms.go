package service

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/netutil"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 短信相关系统设置键与服务商标识常量。
const (
	SettingSMSProvider       = "sms_provider"
	SettingSMSAccessKey      = "sms_access_key"
	SettingSMSAccessSecret   = "sms_access_secret"
	SettingSMSSignName       = "sms_sign_name"
	SettingSMSTemplateCode   = "sms_template_code"
	SettingSMSTemplateParam  = "sms_template_param"
	SettingSMSExpireMinutes  = "sms_code_expire_minutes"
	SettingSMSPNVSSchemeName = "sms_pnvs_scheme_name"

	SMSProviderNone       = "none"
	SMSProviderAliyunSMS  = "aliyun_sms"
	SMSProviderAliyunPNVS = "aliyun_pnvs"
	SMSProviderAliyunOld  = "aliyun" // 兼容历史配置值，等价于 aliyun_sms

	DefaultAliyunSMSEndpoint  = "https://dysmsapi.aliyuncs.com/"
	DefaultAliyunPNVSEndpoint = "https://dypnsapi.aliyuncs.com/"

	defaultSMSExpireMinutes = 5
	maxSMSTemplateParams    = 5
)

var (
	// ErrSMSNotConfigured 表示系统尚未完成可用短信通道配置，严禁静默假报发送成功。
	ErrSMSNotConfigured = errors.New("系统尚未配置可用的短信通道，暂无法发送短信验证码，请联系管理员在系统设置中配置短信服务")

	smsTemplateKeyPattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	cnMobilePattern       = regexp.MustCompile(`^1[0-9]{10}$`)
)

func validateSMSConfig(cfg config.SMSConfig) error {
	provider := NormalizeSMSProvider(cfg.Provider)
	if provider != SMSProviderAliyunSMS && provider != SMSProviderAliyunPNVS {
		return ErrSMSNotConfigured
	}
	if strings.TrimSpace(cfg.AccessKey) == "" ||
		strings.TrimSpace(cfg.AccessSecret) == "" ||
		strings.TrimSpace(cfg.SignName) == "" ||
		strings.TrimSpace(cfg.TemplateCode) == "" {
		return ErrSMSNotConfigured
	}
	return nil
}

// IsConfigured 判断当前是否已完整配置可用的真实短信发送通道。
func (s *SMSService) IsConfigured() bool {
	return validateSMSConfig(s.resolveConfig()) == nil
}

// SetEndpoints 覆盖阿里云短信与 PNVS 接口地址（供单元测试指向本地 mock 网关使用）。
func (s *SMSService) SetEndpoints(smsEndpoint, pnvsEndpoint string) {
	if strings.TrimSpace(smsEndpoint) != "" {
		s.smsEndpoint = strings.TrimSpace(smsEndpoint)
	}
	if strings.TrimSpace(pnvsEndpoint) != "" {
		s.pnvsEndpoint = strings.TrimSpace(pnvsEndpoint)
	}
}

// NormalizeSMSProvider 将配置中的短信服务商值归一化为标准常量。
// 空值与 "none" 归一化为 "none"；历史值 "aliyun" 与 "aliyun_sms" 归一化为 "aliyun_sms"；
// 未知值返回空字符串。
func NormalizeSMSProvider(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", SMSProviderNone:
		return SMSProviderNone
	case SMSProviderAliyunOld, SMSProviderAliyunSMS:
		return SMSProviderAliyunSMS
	case SMSProviderAliyunPNVS:
		return SMSProviderAliyunPNVS
	default:
		return ""
	}
}

// SMSProvider 定义短信发送器抽象接口。
type SMSProvider interface {
	Send(phone, code string) error
}

// SMSProviderError 封装短信网关返回的业务/HTTP 错误，同时区分管理员诊断信息与用户友好提示。
type SMSProviderError struct {
	Provider    string
	StatusCode  int
	Code        string
	Message     string
	RequestID   string
	FriendlyMsg string
}

func (e *SMSProviderError) Error() string {
	parts := make([]string, 0, 4)
	if e.FriendlyMsg != "" {
		parts = append(parts, e.FriendlyMsg)
	}
	detail := make([]string, 0, 3)
	if e.Code != "" {
		detail = append(detail, "Code="+e.Code)
	}
	if e.Message != "" {
		detail = append(detail, "Message="+e.Message)
	}
	if e.RequestID != "" {
		detail = append(detail, "RequestId="+e.RequestID)
	}
	if e.StatusCode > 0 && e.StatusCode != http.StatusOK {
		detail = append(detail, "HTTP="+strconv.Itoa(e.StatusCode))
	}
	if len(detail) > 0 {
		parts = append(parts, "("+strings.Join(detail, ", ")+")")
	}
	if len(parts) == 0 {
		return "短信网关发送失败"
	}
	return strings.Join(parts, " ")
}

// UserSafeMessage 返回面向终端用户的脱敏错误提示，避免暴露网关配置或账号余额细节。
func (e *SMSProviderError) UserSafeMessage() string {
	switch e.Code {
	case "isv.BUSINESS_LIMIT_CONTROL":
		return "该手机号发送过于频繁，请稍后再试"
	case "isv.MOBILE_NUMBER_ILLEGAL":
		return "手机号格式不正确，请核对后重试"
	default:
		return "短信网关发送失败，请稍后重试或联系管理员"
	}
}

// TestSMSParams 描述管理员在线发送测试短信时的可选覆盖参数。
// TemplateParam / PNVSSchemeName 使用指针类型以区分“未传入（沿用已保存值）”与“显式清空”。
type TestSMSParams struct {
	Phone          string
	Provider       string
	AccessKey      string
	AccessSecret   string
	SignName       string
	TemplateCode   string
	TemplateParam  *string
	ExpireMinutes  int
	PNVSSchemeName *string
}

// SMSService 负责短信验证码生成、校验以及阿里云 SMS/PNVS 双通道调度。
type SMSService struct {
	db           *gorm.DB
	defaultCfg   config.SMSConfig
	encKey       []byte
	httpClient   *http.Client
	smsEndpoint  string // 仅测试时覆盖为 httptest 服务地址
	pnvsEndpoint string // 仅测试时覆盖为 httptest 服务地址
	nowFunc      func() time.Time
}

// NewSMSService 创建 SMSService，默认复用具备 Fake-IP 自愈回退能力的 HTTP 客户端。
func NewSMSService(db *gorm.DB, defaultCfg config.SMSConfig) *SMSService {
	return &SMSService{
		db:         db,
		defaultCfg: defaultCfg,
		httpClient: netutil.NewResilientHTTPClient(10 * time.Second),
		nowFunc:    time.Now,
	}
}

// SetEncryptionKey 注入敏感配置解密密钥，用于解密 ENC: 前缀存储的 sms_access_secret。
func (s *SMSService) SetEncryptionKey(key []byte) {
	s.encKey = key
}

// getSettingValue 读取系统设置表中的指定键值（忽略空记录错误）。
func (s *SMSService) getSettingValue(key string) (string, bool) {
	if s.db == nil {
		return "", false
	}
	var setting database.SystemSetting
	if err := s.db.First(&setting, "key = ?", key).Error; err != nil {
		return "", false
	}
	return setting.Value, true
}

func normalizeExpireMinutes(v int) int {
	if v < 1 || v > 60 {
		return defaultSMSExpireMinutes
	}
	return v
}

// resolveConfig 动态合并系统设置表与环境变量回落值，并对加密的 AccessKey Secret 进行解密。
func (s *SMSService) resolveConfig() config.SMSConfig {
	cfg := s.defaultCfg
	cfg.ExpireMinutes = normalizeExpireMinutes(cfg.ExpireMinutes)

	if v, ok := s.getSettingValue(SettingSMSProvider); ok && strings.TrimSpace(v) != "" {
		cfg.Provider = strings.TrimSpace(v)
	}
	if v, ok := s.getSettingValue(SettingSMSAccessKey); ok && strings.TrimSpace(v) != "" {
		cfg.AccessKey = strings.TrimSpace(v)
	}
	if v, ok := s.getSettingValue(SettingSMSAccessSecret); ok && strings.TrimSpace(v) != "" {
		cfg.AccessSecret = strings.TrimSpace(DecryptSecretWithKey(s.encKey, strings.TrimSpace(v)))
	}
	if v, ok := s.getSettingValue(SettingSMSSignName); ok && strings.TrimSpace(v) != "" {
		cfg.SignName = strings.TrimSpace(v)
	}
	if v, ok := s.getSettingValue(SettingSMSTemplateCode); ok && strings.TrimSpace(v) != "" {
		cfg.TemplateCode = strings.TrimSpace(v)
	}
	if v, ok := s.getSettingValue(SettingSMSTemplateParam); ok {
		cfg.TemplateParam = strings.TrimSpace(v)
	}
	if v, ok := s.getSettingValue(SettingSMSExpireMinutes); ok && strings.TrimSpace(v) != "" {
		if parsed, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
			cfg.ExpireMinutes = normalizeExpireMinutes(parsed)
		}
	}
	if v, ok := s.getSettingValue(SettingSMSPNVSSchemeName); ok {
		cfg.PNVSSchemeName = strings.TrimSpace(v)
	}

	normalized := NormalizeSMSProvider(cfg.Provider)
	if normalized == "" {
		normalized = SMSProviderNone
	}
	cfg.Provider = normalized
	return cfg
}

func (s *SMSService) buildProvider(cfg config.SMSConfig) SMSProvider {
	provider := NormalizeSMSProvider(cfg.Provider)
	if (provider == SMSProviderAliyunSMS || provider == SMSProviderAliyunPNVS) &&
		cfg.AccessKey != "" && cfg.AccessSecret != "" && cfg.SignName != "" && cfg.TemplateCode != "" {
		endpoint := s.smsEndpoint
		if provider == SMSProviderAliyunPNVS {
			endpoint = s.pnvsEndpoint
		}
		return &AliyunUnifiedSMSProvider{
			provider:       provider,
			accessKey:      cfg.AccessKey,
			accessSecret:   cfg.AccessSecret,
			signName:       cfg.SignName,
			templateCode:   cfg.TemplateCode,
			templateParam:  cfg.TemplateParam,
			expireMinutes:  normalizeExpireMinutes(cfg.ExpireMinutes),
			pnvsSchemeName: cfg.PNVSSchemeName,
			endpoint:       endpoint,
			httpClient:     s.httpClient,
			nowFunc:        s.nowFunc,
		}
	}
	return &LogSMSProvider{}
}

// SendVerificationCode 生成随机 6 位验证码写入数据库，并通过当前激活的真实短信通道下发。
// 未配置短信通道、手机号非法或网关返回失败时均如实返回错误，并回滚刚写入的记录。
func (s *SMSService) SendVerificationCode(phone, codeType string) error {
	normPhone, err := NormalizeCNPhone(phone)
	if err != nil {
		return err
	}
	phone = normPhone

	if codeType == "sms_cancel" {
		var user database.User
		err := s.db.Where("phone = ? AND phone_verified = ?", phone, true).First(&user).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errors.New("该手机号未绑定或未验证")
			}
			return err
		}

		checkTime := user.CreatedAt
		if user.PhoneBoundAt != nil {
			checkTime = *user.PhoneBoundAt
		}
		if time.Since(checkTime) < 3*24*time.Hour {
			return errors.New("安全校验失败：该手机号绑定时间未满 3 天")
		}
	}

	cfg := s.resolveConfig()
	if err := validateSMSConfig(cfg); err != nil {
		return err
	}

	// 单手机号同一场景每分钟最多发送 1 条验证码
	var recentCount int64
	s.db.Model(&database.VerificationCode{}).
		Where("target = ? AND type = ? AND created_at > ?", phone, codeType, time.Now().Add(-1*time.Minute)).
		Count(&recentCount)
	if recentCount > 0 {
		return errors.New("验证码发送过于频繁，请稍后再试")
	}

	code := generateNumericCode(6)

	vc := &database.VerificationCode{
		ID:        uuid.New().String(),
		Target:    phone,
		Code:      code,
		Type:      codeType,
		Used:      false,
		ExpiresAt: time.Now().Add(time.Duration(cfg.ExpireMinutes) * time.Minute),
	}
	if err := s.db.Create(vc).Error; err != nil {
		return fmt.Errorf("保存验证码失败: %w", err)
	}

	if err := s.buildProvider(cfg).Send(phone, code); err != nil {
		// 网关发送失败时回滚记录，避免用户被 60 秒频控误伤
		_ = s.db.Delete(vc).Error

		var pe *SMSProviderError
		if errors.As(err, &pe) {
			log.Printf("[SMS] 通道 %s 发送失败（目标尾号 %s）: %s", cfg.Provider, maskPhoneTail(phone), pe.Error())
			return errors.New(pe.UserSafeMessage())
		}
		log.Printf("[SMS] 通道 %s 发送异常（目标尾号 %s）: %v", cfg.Provider, maskPhoneTail(phone), err)
		return fmt.Errorf("短信发送失败，请稍后重试或联系管理员检查短信通道")
	}
	// 新验证码成功发出后作废同手机号同类型的历史未使用旧码
	_ = s.db.Model(&database.VerificationCode{}).
		Where("target = ? AND type = ? AND used = ? AND id != ?", phone, codeType, false, vc.ID).
		Update("used", true).Error

	return nil
}

// SendCustomCode 使用调用方指定的验证码直接通过当前激活的真实短信通道发送（用于 Agent 委托确认等场景）。
// 该方法不会重新生成随机码，也不依赖 verification_codes 表校验。
func (s *SMSService) SendCustomCode(phone, code, codeType string) error {
	normPhone, err := NormalizeCNPhone(phone)
	if err != nil {
		return err
	}
	cfg := s.resolveConfig()
	if err := validateSMSConfig(cfg); err != nil {
		return err
	}
	if strings.TrimSpace(code) == "" {
		return errors.New("验证码不能为空")
	}
	if err := s.buildProvider(cfg).Send(normPhone, code); err != nil {
		var pe *SMSProviderError
		if errors.As(err, &pe) {
			log.Printf("[SMS] 通道 %s 发送自定义码(%s)失败（尾号 %s）: %s", cfg.Provider, codeType, maskPhoneTail(normPhone), pe.Error())
			return errors.New(pe.UserSafeMessage())
		}
		log.Printf("[SMS] 通道 %s 发送自定义码(%s)异常（尾号 %s）: %v", cfg.Provider, codeType, maskPhoneTail(normPhone), err)
		return fmt.Errorf("短信发送失败，请稍后重试")
	}
	return nil
}

// SendTestSMS 使用管理员表单当前配置（空密钥或含掩码时回落至已保存密钥）向指定手机号发送真实测试短信，
// 不写入 verification_codes 表，成功后返回脱敏后的 TemplateParam JSON 预览。
func (s *SMSService) SendTestSMS(params TestSMSParams) (string, error) {
	normPhone, err := NormalizeCNPhone(params.Phone)
	if err != nil {
		return "", err
	}

	cfg := s.resolveConfig()

	if strings.TrimSpace(params.Provider) != "" {
		normalized := NormalizeSMSProvider(params.Provider)
		if normalized == "" {
			return "", errors.New("不支持的短信服务商，请选择阿里云标准短信 (SMS) 或短信认证 (PNVS)")
		}
		cfg.Provider = normalized
	}
	if cfg.Provider != SMSProviderAliyunSMS && cfg.Provider != SMSProviderAliyunPNVS {
		return "", errors.New("请先选择「阿里云标准短信 (SMS)」或「阿里云短信认证 (PNVS)」后再发送测试短信")
	}

	if v := strings.TrimSpace(params.AccessKey); v != "" {
		cfg.AccessKey = v
	}
	if v := strings.TrimSpace(params.AccessSecret); v != "" && !strings.Contains(v, "*") {
		cfg.AccessSecret = v
	}
	if v := strings.TrimSpace(params.SignName); v != "" {
		cfg.SignName = v
	}
	if v := strings.TrimSpace(params.TemplateCode); v != "" {
		cfg.TemplateCode = v
	}
	if params.TemplateParam != nil {
		cfg.TemplateParam = strings.TrimSpace(*params.TemplateParam)
	}
	if params.ExpireMinutes > 0 {
		cfg.ExpireMinutes = normalizeExpireMinutes(params.ExpireMinutes)
	}
	if params.PNVSSchemeName != nil {
		cfg.PNVSSchemeName = strings.TrimSpace(*params.PNVSSchemeName)
	}

	if cfg.AccessKey == "" {
		return "", errors.New("请先填写阿里云 AccessKey ID")
	}
	if cfg.AccessSecret == "" {
		return "", errors.New("请先填写阿里云 AccessKey Secret（若此前已保存则留空即可复用）")
	}
	if cfg.SignName == "" {
		return "", errors.New("请先填写短信签名 (Sign Name)")
	}
	if cfg.TemplateCode == "" {
		return "", errors.New("请先填写短信模板 CODE (Template Code)")
	}

	// 提前校验模板参数并生成脱敏预览
	preview, err := RenderSMSTemplateParam(cfg.Provider, cfg.TemplateParam, "******", cfg.ExpireMinutes)
	if err != nil {
		return "", err
	}

	testCode := generateNumericCode(6)
	endpoint := s.smsEndpoint
	if cfg.Provider == SMSProviderAliyunPNVS {
		endpoint = s.pnvsEndpoint
	}
	p := &AliyunUnifiedSMSProvider{
		provider:       cfg.Provider,
		accessKey:      cfg.AccessKey,
		accessSecret:   cfg.AccessSecret,
		signName:       cfg.SignName,
		templateCode:   cfg.TemplateCode,
		templateParam:  cfg.TemplateParam,
		expireMinutes:  cfg.ExpireMinutes,
		pnvsSchemeName: cfg.PNVSSchemeName,
		endpoint:       endpoint,
		httpClient:     s.httpClient,
		nowFunc:        s.nowFunc,
	}

	if err := p.Send(normPhone, testCode); err != nil {
		return "", err
	}
	return preview, nil
}

// VerifyCode 校验短信验证码有效性（带失败次数上限与原子消费）并在通过后标记为已使用。
func (s *SMSService) VerifyCode(target, code, codeType string) error {
	var vc database.VerificationCode
	err := s.db.Where("target = ? AND type = ? AND used = ? AND expires_at > ?",
		target, codeType, false, time.Now()).
		Order("created_at DESC").
		First(&vc).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return ErrInvalidCode
	}
	if err != nil {
		return fmt.Errorf("校验验证码失败: %w", err)
	}

	if vc.Attempts >= 5 {
		_ = s.db.Model(&vc).Update("used", true).Error
		return errors.New("验证码已失效，请重新获取")
	}

	if subtle.ConstantTimeCompare([]byte(vc.Code), []byte(code)) != 1 {
		_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
			UpdateColumn("attempts", gorm.Expr("attempts + 1")).Error
		if vc.Attempts+1 >= 5 {
			_ = s.db.Model(&database.VerificationCode{}).Where("id = ?", vc.ID).
				Update("used", true).Error
		}
		return ErrInvalidCode
	}

	res := s.db.Model(&database.VerificationCode{}).
		Where("id = ? AND used = ? AND attempts < 5", vc.ID, false).
		Updates(map[string]interface{}{
			"used":     true,
			"attempts": gorm.Expr("attempts + 1"),
		})
	if res.Error != nil {
		return fmt.Errorf("消费验证码失败: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return ErrInvalidCode
	}
	return nil
}

// NormalizeCNPhone 规范化中国大陆 11 位手机号，支持剥离空白、连字符与 +86 / 0086 / 86 前缀。
func NormalizeCNPhone(raw string) (string, error) {
	cleaned := strings.TrimSpace(raw)
	replacer := strings.NewReplacer(" ", "", "\t", "", "\r", "", "\n", "", "-", "")
	cleaned = replacer.Replace(cleaned)

	switch {
	case strings.HasPrefix(cleaned, "+86"):
		cleaned = strings.TrimPrefix(cleaned, "+86")
	case strings.HasPrefix(cleaned, "0086"):
		cleaned = strings.TrimPrefix(cleaned, "0086")
	case len(cleaned) == 13 && strings.HasPrefix(cleaned, "861"):
		cleaned = strings.TrimPrefix(cleaned, "86")
	}

	if !cnMobilePattern.MatchString(cleaned) {
		return "", errors.New("手机号格式不正确，请输入 11 位中国大陆手机号")
	}
	return cleaned, nil
}

// RenderSMSTemplateParam 将模板参数 JSON 映射渲染为发送给阿里云的 TemplateParam 字符串。
// rawTemplate 为空时按服务商智能生成默认参数：PNVS -> {"code":"...","min":"..."}，SMS -> {"code":"..."}。
func RenderSMSTemplateParam(provider, rawTemplate, code string, expireMinutes int) (string, error) {
	expireMinutes = normalizeExpireMinutes(expireMinutes)
	minStr := strconv.Itoa(expireMinutes)

	trimmed := strings.TrimSpace(rawTemplate)
	if trimmed == "" {
		defaults := map[string]string{"code": code}
		if NormalizeSMSProvider(provider) == SMSProviderAliyunPNVS {
			defaults["min"] = minStr
		}
		return marshalJSONCompact(defaults)
	}

	var rawMap map[string]interface{}
	if err := json.Unmarshal([]byte(trimmed), &rawMap); err != nil {
		return "", errors.New("短信模板参数必须是合法的 JSON 对象")
	}
	if len(rawMap) < 1 || len(rawMap) > maxSMSTemplateParams {
		return "", fmt.Errorf("短信模板参数数量须在 1 至 %d 个之间", maxSMSTemplateParams)
	}

	rendered := make(map[string]string, len(rawMap))
	hasCodePlaceholder := false
	for k, v := range rawMap {
		if !smsTemplateKeyPattern.MatchString(k) {
			return "", fmt.Errorf("短信模板参数名 %q 不合法，仅支持字母、数字和下划线且不能以数字开头", k)
		}

		var valStr string
		switch typed := v.(type) {
		case string:
			valStr = typed
		case float64:
			valStr = strconv.FormatFloat(typed, 'f', -1, 64)
		case bool:
			valStr = strconv.FormatBool(typed)
		default:
			return "", fmt.Errorf("短信模板参数 %q 的值必须是字符串、数字或布尔值", k)
		}

		if strings.Contains(valStr, "{{code}}") || strings.Contains(valStr, "${code}") {
			hasCodePlaceholder = true
		}

		valStr = strings.ReplaceAll(valStr, "{{code}}", code)
		valStr = strings.ReplaceAll(valStr, "${code}", code)
		valStr = strings.ReplaceAll(valStr, "{{min}}", minStr)
		valStr = strings.ReplaceAll(valStr, "${min}", minStr)
		rendered[k] = valStr
	}

	if !hasCodePlaceholder {
		return "", errors.New("短信模板参数中必须包含验证码占位符 {{code}} 或 ${code}")
	}

	return marshalJSONCompact(rendered)
}

// ValidateSMSTemplateParamSetting 校验管理员保存的短信模板参数映射 JSON。
func ValidateSMSTemplateParamSetting(rawTemplate string) error {
	if strings.TrimSpace(rawTemplate) == "" {
		return nil
	}
	_, err := RenderSMSTemplateParam(SMSProviderAliyunSMS, rawTemplate, "123456", defaultSMSExpireMinutes)
	return err
}

func marshalJSONCompact(v interface{}) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return "", err
	}
	return strings.TrimSuffix(buf.String(), "\n"), nil
}

// aliyunPercentEncode 严格执行 RFC 3986 百分比编码，匹配阿里云 RPC V1 签名要求。
func aliyunPercentEncode(s string) string {
	var b strings.Builder
	b.Grow(len(s) * 2)
	const hexDigits = "0123456789ABCDEF"
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') ||
			(c >= 'a' && c <= 'z') ||
			(c >= '0' && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			b.WriteByte('%')
			b.WriteByte(hexDigits[c>>4])
			b.WriteByte(hexDigits[c&0x0F])
		}
	}
	return b.String()
}

// SignAliyunRPC 按阿里云 OpenAPI RPC V1 规范（HMAC-SHA1 + Base64）计算请求签名并返回表单请求体。
func SignAliyunRPC(method string, params map[string]string, accessSecret string) (formBody string, signature string) {
	keys := make([]string, 0, len(params))
	for k := range params {
		if k == "Signature" {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)

	encodedPairs := make([]string, 0, len(keys))
	for _, k := range keys {
		encodedPairs = append(encodedPairs, aliyunPercentEncode(k)+"="+aliyunPercentEncode(params[k]))
	}
	canonicalized := strings.Join(encodedPairs, "&")
	stringToSign := strings.ToUpper(strings.TrimSpace(method)) + "&%2F&" + aliyunPercentEncode(canonicalized)

	mac := hmac.New(sha1.New, []byte(accessSecret+"&"))
	mac.Write([]byte(stringToSign))
	signature = base64.StdEncoding.EncodeToString(mac.Sum(nil))
	formBody = "Signature=" + aliyunPercentEncode(signature) + "&" + canonicalized
	return formBody, signature
}

// AliyunUnifiedSMSProvider 统一封装阿里云标准短信（dysmsapi/SendSms）与短信认证（dypnsapi/SendSmsVerifyCode）。
type AliyunUnifiedSMSProvider struct {
	provider       string
	accessKey      string
	accessSecret   string
	signName       string
	templateCode   string
	templateParam  string
	expireMinutes  int
	pnvsSchemeName string
	endpoint       string
	httpClient     *http.Client
	nowFunc        func() time.Time
}

// AliyunSMSProvider 保留原有导出类型名，兼容旧代码引用（等价于 aliyun_sms）。
type AliyunSMSProvider struct {
	accessKey    string
	accessSecret string
	signName     string
	templateCode string
}

// NewAliyunSMSProvider 创建兼容旧签名的阿里云标准短信发送器。
func NewAliyunSMSProvider(cfg config.SMSConfig) *AliyunSMSProvider {
	return &AliyunSMSProvider{
		accessKey:    cfg.AccessKey,
		accessSecret: cfg.AccessSecret,
		signName:     cfg.SignName,
		templateCode: cfg.TemplateCode,
	}
}

// Send 调用统一的阿里云标准短信发送逻辑。
func (p *AliyunSMSProvider) Send(phone, code string) error {
	if strings.TrimSpace(p.accessKey) == "" ||
		strings.TrimSpace(p.accessSecret) == "" ||
		strings.TrimSpace(p.signName) == "" ||
		strings.TrimSpace(p.templateCode) == "" {
		return ErrSMSNotConfigured
	}
	u := &AliyunUnifiedSMSProvider{
		provider:     SMSProviderAliyunSMS,
		accessKey:    p.accessKey,
		accessSecret: p.accessSecret,
		signName:     p.signName,
		templateCode: p.templateCode,
	}
	return u.Send(phone, code)
}

type aliyunRPCResponse struct {
	Code      string `json:"Code"`
	Message   string `json:"Message"`
	RequestId string `json:"RequestId"`
}

// Send 按通道类型构造 RPC 参数、计算 HMAC-SHA1 签名并向阿里云网关发起 POST 表单请求。
func (p *AliyunUnifiedSMSProvider) Send(phone, code string) error {
	normPhone, err := NormalizeCNPhone(phone)
	if err != nil {
		return err
	}

	expireMinutes := normalizeExpireMinutes(p.expireMinutes)
	paramJSON, err := RenderSMSTemplateParam(p.provider, p.templateParam, code, expireMinutes)
	if err != nil {
		return err
	}

	now := time.Now
	if p.nowFunc != nil {
		now = p.nowFunc
	}

	params := map[string]string{
		"AccessKeyId":      p.accessKey,
		"Format":           "JSON",
		"RegionId":         "cn-hangzhou",
		"SignatureMethod":  "HMAC-SHA1",
		"SignatureNonce":   uuid.New().String(),
		"SignatureVersion": "1.0",
		"Timestamp":        now().UTC().Format("2006-01-02T15:04:05Z"),
		"Version":          "2017-05-25",
		"SignName":         p.signName,
		"TemplateCode":     p.templateCode,
		"TemplateParam":    paramJSON,
	}

	endpoint := strings.TrimSpace(p.endpoint)
	switch NormalizeSMSProvider(p.provider) {
	case SMSProviderAliyunPNVS:
		if endpoint == "" {
			endpoint = DefaultAliyunPNVSEndpoint
		}
		params["Action"] = "SendSmsVerifyCode"
		params["CountryCode"] = "86"
		params["PhoneNumber"] = normPhone
		params["ValidTime"] = strconv.Itoa(expireMinutes * 60)
		if scheme := strings.TrimSpace(p.pnvsSchemeName); scheme != "" {
			params["SchemeName"] = scheme
		}
	default:
		if endpoint == "" {
			endpoint = DefaultAliyunSMSEndpoint
		}
		params["Action"] = "SendSms"
		params["PhoneNumbers"] = normPhone
	}

	formBody, _ := SignAliyunRPC(http.MethodPost, params, p.accessSecret)

	client := p.httpClient
	if client == nil {
		client = netutil.NewResilientHTTPClient(10 * time.Second)
	}

	req, err := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(formBody))
	if err != nil {
		return fmt.Errorf("构造阿里云短信请求失败: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("连接阿里云短信网关失败: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return fmt.Errorf("读取阿里云短信响应失败: %w", err)
	}

	var rpcResp aliyunRPCResponse
	if err := json.Unmarshal(body, &rpcResp); err != nil {
		return &SMSProviderError{
			Provider:    p.provider,
			StatusCode:  resp.StatusCode,
			Message:     string(bytes.TrimSpace(body)),
			FriendlyMsg: "阿里云短信网关返回了无法解析的响应",
		}
	}

	if resp.StatusCode == http.StatusOK && strings.EqualFold(rpcResp.Code, "OK") {
		return nil
	}

	return &SMSProviderError{
		Provider:    p.provider,
		StatusCode:  resp.StatusCode,
		Code:        rpcResp.Code,
		Message:     rpcResp.Message,
		RequestID:   rpcResp.RequestId,
		FriendlyMsg: translateAliyunSMSError(rpcResp.Code),
	}
}

func translateAliyunSMSError(code string) string {
	switch code {
	case "isv.BUSINESS_LIMIT_CONTROL":
		return "触发阿里云短信频率限制（单号码每分钟/每小时/每日上限）"
	case "isv.MOBILE_NUMBER_ILLEGAL":
		return "手机号格式不被运营商接受"
	case "isv.SMS_SIGNATURE_ILLEGAL":
		return "短信签名不合法或尚未通过审核（PNVS 需使用赠送签名或已审核签名）"
	case "isv.SMS_TEMPLATE_ILLEGAL":
		return "短信模板 CODE 不合法或尚未通过审核（PNVS 赠送签名必须搭配赠送模板）"
	case "isv.TEMPLATE_MISSING_PARAMETERS":
		return "短信模板缺少必填变量参数，请检查 1~2 参数配置是否与模板占位符一致"
	case "isv.TEMPLATE_PARAMS_ILLEGAL":
		return "短信模板变量内容不符合阿里云合规要求（如包含非法链接或过长文本）"
	case "isv.AMOUNT_NOT_ENOUGH":
		return "阿里云账户余额或短信套餐包余量不足"
	case "InvalidAccessKeyId.NotFound":
		return "阿里云 AccessKey ID 不存在或已被禁用"
	case "SignatureDoesNotMatch":
		return "阿里云 AccessKey Secret 不匹配，请核对密钥"
	case "Forbidden.RAM", "AccessDenied":
		return "当前 RAM 子账号缺少对应短信发送权限（SMS 需 AliyunDysmsFullAccess，PNVS 需 AliyunDypnsFullAccess）"
	default:
		return "阿里云短信网关拒绝了发送请求"
	}
}

func maskPhoneTail(phone string) string {
	if len(phone) <= 4 {
		return "****"
	}
	return "****" + phone[len(phone)-4:]
}

// LogSMSProvider 仅用于本地开发调试，在服务端日志输出占位提示。
type LogSMSProvider struct{}

// Send 在开发模式下打印验证码日志（不调用外部短信网关）。
func (p *LogSMSProvider) Send(phone, code string) error {
	fmt.Printf("[SMS-DEV] Verification code for %s: %s\n", phone, code)
	return nil
}
