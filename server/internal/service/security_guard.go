package service

import (
	"context"
	"crypto/rand"
	"errors"
	"math/big"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"sso-server/internal/database"

	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"
)

const (
	// SettingAdaptiveRiskMode 自适应风控策略配置键。
	SettingAdaptiveRiskMode = "adaptive_risk_mode"
	// AdaptiveRiskModeStrict 严格模式（同 Google：新设备或高危环境自动触发 Step-up 2FA）。
	AdaptiveRiskModeStrict = "strict"
	// AdaptiveRiskModeBalanced 平衡模式（仅异地/非常用设备且非常用位置触发）。
	AdaptiveRiskModeBalanced = "balanced"
	// AdaptiveRiskModeOff 关闭自适应风控（仅尊重用户显式开启的 2FA 或强制策略）。
	AdaptiveRiskModeOff = "off"

	// SettingAuthTimingFloorMs 认证核心端点最小核验耗时窗口（毫秒）配置键。
	SettingAuthTimingFloorMs = "auth_timing_floor_ms"
	// DefaultAuthTimingFloor 生产与本地运行默认核验基线（400ms）。
	DefaultAuthTimingFloor = 400 * time.Millisecond
	// DefaultAuthTimingJitter 叠加的密码学随机正抖动上限（0~45ms）。
	DefaultAuthTimingJitter = 45 * time.Millisecond

	ipRiskWindow             = 10 * time.Minute
	ipBlockDuration          = 10 * time.Minute
	ipBlockDistinctTargets   = 5
	ipBlockTotalFailures     = 15
	ipElevatedTotalFailures  = 3
	ipElevatedDistinctTarget = 2

	totpReplayTTL        = 90 * time.Second
	tempTokenFailureTTL  = 15 * time.Minute
	maxSecurityMapSize   = 10000
	defaultTwoFactorMaxF = 5
)

var (
	// ErrIPTemporarilyBlocked 单 IP 短时跨号撞库或爆破触发熔断封禁。
	ErrIPTemporarilyBlocked = errors.New("当前网络环境异常请求过多，请稍后再试")
	// ErrTwoFactorMaxAttempts 同一临时验证令牌连续输错达到上限。
	ErrTwoFactorMaxAttempts = errors.New("验证失败次数过多，请重新登录")
	// ErrTOTPCodeReplayed 同一 30s 时间步内已使用的 TOTP 码被二次重放。
	ErrTOTPCodeReplayed = errors.New("该动态验证码已使用，请等待下一个验证码")

	dummyBcryptHash []byte
)

func init() {
	// 预生成与注册相同 cost 的 Dummy Bcrypt 哈希，消除账号存在/不存在的 CPU 耗时差。
	seed := make([]byte, 32)
	if _, err := rand.Read(seed); err != nil {
		seed = []byte("sso-dummy-constant-time-bcrypt-seed-fallback")
	}
	hash, err := bcrypt.GenerateFromPassword(seed, bcrypt.DefaultCost+2)
	if err != nil {
		panic("初始化 Dummy Bcrypt 哈希失败: " + err.Error())
	}
	dummyBcryptHash = hash
}

// BurnDummyPasswordHash 执行一次等价成本的 Dummy Bcrypt 比对以抵御时间侧信道枚举。
func BurnDummyPasswordHash(plainPassword string) {
	_ = bcrypt.CompareHashAndPassword(dummyBcryptHash, []byte(plainPassword))
}

// VerifyPasswordConstantTime 恒定成本校验密码；无哈希时照常消耗 Dummy Bcrypt。
func VerifyPasswordConstantTime(passwordHash, plainPassword string) bool {
	if strings.TrimSpace(passwordHash) == "" {
		BurnDummyPasswordHash(plainPassword)
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(passwordHash), []byte(plainPassword)) == nil
}

type ipRiskEntry struct {
	failures        []time.Time
	distinctTargets map[string]time.Time
	blockedUntil    time.Time
	lastSeen        time.Time
}

type tempTokenFailureEntry struct {
	count     int
	expiresAt time.Time
}

// SecurityGuard 封装内存级 IP 跨号撞库熔断、TOTP 防重放与临时令牌错码熔断（无后台协程，惰性清理+容量上限）。
type SecurityGuard struct {
	mu               sync.Mutex
	ipRisks          map[string]*ipRiskEntry
	usedTOTPs        map[string]time.Time
	tempTokenFails   map[string]*tempTokenFailureEntry
	lastCleanupAt    time.Time
	cleanupThreshold time.Duration
}

// NewSecurityGuard 创建风控防护器实例。
func NewSecurityGuard() *SecurityGuard {
	return &SecurityGuard{
		ipRisks:          make(map[string]*ipRiskEntry),
		usedTOTPs:        make(map[string]time.Time),
		tempTokenFails:   make(map[string]*tempTokenFailureEntry),
		cleanupThreshold: time.Minute,
	}
}

func (g *SecurityGuard) maybeCleanupLocked(now time.Time) {
	needCleanup := len(g.ipRisks) > maxSecurityMapSize ||
		len(g.usedTOTPs) > maxSecurityMapSize ||
		len(g.tempTokenFails) > maxSecurityMapSize ||
		(!g.lastCleanupAt.IsZero() && now.Sub(g.lastCleanupAt) >= g.cleanupThreshold)
	if !needCleanup && !g.lastCleanupAt.IsZero() {
		return
	}
	g.lastCleanupAt = now

	cutoff := now.Add(-ipRiskWindow)
	for ip, e := range g.ipRisks {
		g.pruneIPEntryLocked(e, now, cutoff)
		if len(e.failures) == 0 && len(e.distinctTargets) == 0 && !now.Before(e.blockedUntil) {
			delete(g.ipRisks, ip)
		}
	}
	if len(g.ipRisks) > maxSecurityMapSize {
		for ip := range g.ipRisks {
			delete(g.ipRisks, ip)
			if len(g.ipRisks) <= maxSecurityMapSize/2 {
				break
			}
		}
	}

	for key, exp := range g.usedTOTPs {
		if !now.Before(exp) {
			delete(g.usedTOTPs, key)
		}
	}
	if len(g.usedTOTPs) > maxSecurityMapSize {
		for key := range g.usedTOTPs {
			delete(g.usedTOTPs, key)
			if len(g.usedTOTPs) <= maxSecurityMapSize/2 {
				break
			}
		}
	}

	for key, e := range g.tempTokenFails {
		if !now.Before(e.expiresAt) {
			delete(g.tempTokenFails, key)
		}
	}
	if len(g.tempTokenFails) > maxSecurityMapSize {
		for key := range g.tempTokenFails {
			delete(g.tempTokenFails, key)
			if len(g.tempTokenFails) <= maxSecurityMapSize/2 {
				break
			}
		}
	}
}

func (g *SecurityGuard) pruneIPEntryLocked(e *ipRiskEntry, now, cutoff time.Time) {
	keep := e.failures[:0]
	for _, ts := range e.failures {
		if ts.After(cutoff) {
			keep = append(keep, ts)
		}
	}
	e.failures = keep

	for target, ts := range e.distinctTargets {
		if !ts.After(cutoff) {
			delete(e.distinctTargets, target)
		}
	}
	if !e.blockedUntil.IsZero() && !now.Before(e.blockedUntil) {
		e.blockedUntil = time.Time{}
	}
}

func normalizeGuardIP(ip string) string {
	return strings.TrimSpace(ip)
}

func normalizeTargetKey(target string) string {
	t := strings.ToLower(strings.TrimSpace(target))
	if t == "" {
		return ""
	}
	return hashToken("target:" + t)
}

// CheckIPBlocked 判断指定 IP 是否处于临时熔断封禁期内。
func (g *SecurityGuard) CheckIPBlocked(ip string) bool {
	ip = normalizeGuardIP(ip)
	if ip == "" {
		return false
	}
	now := time.Now()
	g.mu.Lock()
	defer g.mu.Unlock()
	g.maybeCleanupLocked(now)

	e, ok := g.ipRisks[ip]
	if !ok {
		return false
	}
	return now.Before(e.blockedUntil)
}

// RecordAuthFailure 记录一次认证失败并判定是否触发 IP 临时熔断。
func (g *SecurityGuard) RecordAuthFailure(ip, targetKey string) bool {
	ip = normalizeGuardIP(ip)
	if ip == "" {
		return false
	}
	now := time.Now()
	cutoff := now.Add(-ipRiskWindow)
	hashedTarget := normalizeTargetKey(targetKey)

	g.mu.Lock()
	defer g.mu.Unlock()
	g.maybeCleanupLocked(now)

	e, ok := g.ipRisks[ip]
	if !ok {
		e = &ipRiskEntry{
			distinctTargets: make(map[string]time.Time),
		}
		g.ipRisks[ip] = e
	}
	g.pruneIPEntryLocked(e, now, cutoff)
	e.lastSeen = now
	e.failures = append(e.failures, now)
	if hashedTarget != "" {
		e.distinctTargets[hashedTarget] = now
	}

	if len(e.distinctTargets) >= ipBlockDistinctTargets || len(e.failures) >= ipBlockTotalFailures {
		e.blockedUntil = now.Add(ipBlockDuration)
		return true
	}
	return now.Before(e.blockedUntil)
}

// IsIPElevatedRisk 判断指定 IP 近期是否存在失败激增或跨号试探迹象。
func (g *SecurityGuard) IsIPElevatedRisk(ip string) bool {
	ip = normalizeGuardIP(ip)
	if ip == "" {
		return false
	}
	now := time.Now()
	cutoff := now.Add(-ipRiskWindow)

	g.mu.Lock()
	defer g.mu.Unlock()
	g.maybeCleanupLocked(now)

	e, ok := g.ipRisks[ip]
	if !ok {
		return false
	}
	g.pruneIPEntryLocked(e, now, cutoff)
	if now.Before(e.blockedUntil) {
		return true
	}
	return len(e.failures) >= ipElevatedTotalFailures || len(e.distinctTargets) >= ipElevatedDistinctTarget
}

// ConsumeTOTP 校验 TOTP 并拦截同一时间窗内已消费动态码的二次重放（RFC 6238 §5.2）。
func (g *SecurityGuard) ConsumeTOTP(userID, secret, code string) (valid bool, replayed bool) {
	trimmed := strings.TrimSpace(code)
	if secret == "" || trimmed == "" {
		return false, false
	}
	if !totp.Validate(trimmed, secret) {
		return false, false
	}
	key := hashToken("totp_replay:" + userID + ":" + trimmed)
	now := time.Now()

	g.mu.Lock()
	defer g.mu.Unlock()
	g.maybeCleanupLocked(now)

	if exp, exists := g.usedTOTPs[key]; exists && now.Before(exp) {
		return false, true
	}
	g.usedTOTPs[key] = now.Add(totpReplayTTL)
	return true, false
}

// MarkTOTPUsed 在完成绑定确认等场景下登记已消费的动态码，防止同窗立即复用。
func (g *SecurityGuard) MarkTOTPUsed(userID, code string) {
	trimmed := strings.TrimSpace(code)
	if userID == "" || trimmed == "" {
		return
	}
	key := hashToken("totp_replay:" + userID + ":" + trimmed)
	now := time.Now()

	g.mu.Lock()
	defer g.mu.Unlock()
	g.maybeCleanupLocked(now)
	g.usedTOTPs[key] = now.Add(totpReplayTTL)
}

// RecordTempTokenFailure 统计临时令牌连续校验失败次数；达到上限时返回 true 并清理记录。
func (g *SecurityGuard) RecordTempTokenFailure(tokenHash string, maxAttempts int) bool {
	if tokenHash == "" {
		return false
	}
	if maxAttempts <= 0 {
		maxAttempts = defaultTwoFactorMaxF
	}
	now := time.Now()

	g.mu.Lock()
	defer g.mu.Unlock()
	g.maybeCleanupLocked(now)

	e, ok := g.tempTokenFails[tokenHash]
	if !ok || !now.Before(e.expiresAt) {
		e = &tempTokenFailureEntry{
			count:     0,
			expiresAt: now.Add(tempTokenFailureTTL),
		}
		g.tempTokenFails[tokenHash] = e
	}
	e.count++
	e.expiresAt = now.Add(tempTokenFailureTTL)
	if e.count >= maxAttempts {
		delete(g.tempTokenFails, tokenHash)
		return true
	}
	return false
}

// ClearTempTokenFailure 清除指定临时令牌的失败计数。
func (g *SecurityGuard) ClearTempTokenFailure(tokenHash string) {
	if tokenHash == "" {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.tempTokenFails, tokenHash)
}

// SetTimingFloorForTest 仅用于单元测试显式覆盖认证耗时对齐基线。
func (s *AuthService) SetTimingFloorForTest(d time.Duration) {
	s.timingFloorOverride = &d
}

// IsIPBlocked 对外暴露当前 IP 是否处于风控熔断封禁期内。
func (s *AuthService) IsIPBlocked(ip string) bool {
	if s.securityGuard == nil {
		return false
	}
	return s.securityGuard.CheckIPBlocked(ip)
}

// ValidateUserTOTP 校验用户 TOTP 动态码并执行同窗口防重放检查。
func (s *AuthService) ValidateUserTOTP(userID, secret, code string) error {
	if s.securityGuard == nil {
		if !totp.Validate(strings.TrimSpace(code), secret) {
			return errors.New("两步验证码错误")
		}
		return nil
	}
	valid, replayed := s.securityGuard.ConsumeTOTP(userID, secret, code)
	if replayed {
		return ErrTOTPCodeReplayed
	}
	if !valid {
		return errors.New("两步验证码错误")
	}
	return nil
}

func (s *AuthService) resolveAuthTimingFloor() time.Duration {
	if s.timingFloorOverride != nil {
		return *s.timingFloorOverride
	}
	if raw := strings.TrimSpace(os.Getenv("AUTH_TIMING_FLOOR_MS")); raw != "" {
		if ms, err := strconv.Atoi(raw); err == nil && ms >= 0 && ms <= 2000 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	if s.db != nil {
		var setting database.SystemSetting
		if err := s.db.Where("key = ?", SettingAuthTimingFloorMs).First(&setting).Error; err == nil {
			if ms, perr := strconv.Atoi(strings.TrimSpace(setting.Value)); perr == nil && ms >= 0 && ms <= 2000 {
				return time.Duration(ms) * time.Millisecond
			}
		}
	}
	if testing.Testing() {
		return 0
	}
	return DefaultAuthTimingFloor
}

// EnforceAuthTiming 将认证核心端点响应对齐至稳重核验窗口（基线 + 密码学随机正抖动）。
func (s *AuthService) EnforceAuthTiming(ctx context.Context, startedAt time.Time) {
	floor := s.resolveAuthTimingFloor()
	if floor <= 0 {
		return
	}
	var jitter time.Duration
	if DefaultAuthTimingJitter > 0 {
		if n, err := rand.Int(rand.Reader, big.NewInt(int64(DefaultAuthTimingJitter)+1)); err == nil {
			jitter = time.Duration(n.Int64())
		}
	}
	target := floor + jitter
	rem := target - time.Since(startedAt)
	if rem <= 0 {
		return
	}
	timer := time.NewTimer(rem)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-ctx.Done():
	}
}
