package service

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"gorm.io/gorm"
)

// AIOpsService 提供规则化安全运维分析：
// 从审计日志、用户与会话表中检测异常模式，生成结构化运维报告。
// 报告既可直接供管理员阅读，也作为 AI 助手（LLM）的上下文输入。
//
// 设计原则：所有检测均为只读查询 + 阈值规则，不做自动处置；
// 处置动作（禁用用户、强退会话）必须由管理员或 AI 助手经人工确认后执行。
type AIOpsService struct {
	db  *gorm.DB
	cfg *config.Config
}

func NewAIOpsService(db *gorm.DB, cfg *config.Config) *AIOpsService {
	return &AIOpsService{db: db, cfg: cfg}
}

// Finding 是一条检测发现。
type Finding struct {
	Rule        string                 `json:"rule"`         // 规则 ID
	Severity    string                 `json:"severity"`     // high / medium / low
	Title       string                 `json:"title"`        // 中文标题
	Description string                 `json:"description"`  // 详情
	Suggestions []string               `json:"suggestions"`  // 处置建议
	Evidence    map[string]interface{} `json:"evidence"`     // 证据数据（已脱敏）
}

// OpsReport 是一次完整巡检报告。
type OpsReport struct {
	GeneratedAt  time.Time `json:"generated_at"`
	WindowHours  int       `json:"window_hours"`
	Findings     []Finding `json:"findings"`
	Stats        OpsStats  `json:"stats"`
	HealthScore  int       `json:"health_score"` // 0-100，扣分制
}

// OpsStats 是巡检窗口内的基础统计。
type OpsStats struct {
	TotalUsers       int64            `json:"total_users"`
	ActiveUsers      int64            `json:"active_users"`
	LockedUsers      int64            `json:"locked_users"`
	ActiveSessions    int64            `json:"active_sessions"`
	PortalSessions    int64            `json:"portal_sessions"`
	AppSessions       int64            `json:"app_sessions"`
	TotalAuditLogs    int64            `json:"total_audit_logs"`
	LoginCount       int64            `json:"login_count"`
	LoginByMethod    map[string]int64 `json:"login_by_method"`
	TopIPs           []IPCount        `json:"top_ips"`
	DeniedDelegations int64           `json:"denied_delegations"`
}

// IPCount 是 IP 维度的计数。
type IPCount struct {
	IP    string `json:"ip"`
	Count int64  `json:"count"`
}

// Analyze 执行一次完整巡检。windowHours 为分析窗口（小时）。
func (s *AIOpsService) Analyze(windowHours int) *OpsReport {
	if windowHours <= 0 {
		windowHours = 24
	}
	since := time.Now().Add(-time.Duration(windowHours) * time.Hour)

	report := &OpsReport{
		GeneratedAt: time.Now(),
		WindowHours: windowHours,
		Findings:    []Finding{},
		Stats:       OpsStats{LoginByMethod: map[string]int64{}},
		HealthScore: 100,
	}

	s.collectStats(since, report)
	s.detectBruteForce(since, report)
	s.detectLockedUsers(report)
	s.detectSuspiciousIPs(since, report)
	s.detectSessionAnomalies(since, report)
	s.detectAgentAnomalies(since, report)
	s.detectDormantAdmins(report)

	// 健康分：按 severity 扣分（high -15，medium -7，low -3），下限 0
	for _, f := range report.Findings {
		switch f.Severity {
		case "high":
			report.HealthScore -= 15
		case "medium":
			report.HealthScore -= 7
		case "low":
			report.HealthScore -= 3
		}
	}
	if report.HealthScore < 0 {
		report.HealthScore = 0
	}

	// 严重度排序：high → medium → low
	sort.SliceStable(report.Findings, func(i, j int) bool {
		rank := map[string]int{"high": 0, "medium": 1, "low": 2}
		return rank[report.Findings[i].Severity] < rank[report.Findings[j].Severity]
	})

	return report
}

// ---------- 统计收集 ----------

func (s *AIOpsService) collectStats(since time.Time, report *OpsReport) {
	st := &report.Stats
	s.db.Model(&database.User{}).Count(&st.TotalUsers)
	s.db.Model(&database.User{}).Where("is_active = ?", true).Count(&st.ActiveUsers)
	now := time.Now()
	s.db.Model(&database.User{}).Where("locked_until IS NOT NULL AND locked_until > ?", now).Count(&st.LockedUsers)
	s.db.Model(&database.Session{}).Where("expires_at > ?", now).Count(&st.ActiveSessions)
	s.db.Model(&database.Session{}).Where("(session_type = ? OR session_type = '') AND expires_at > ?", SessionTypePortal, now).Count(&st.PortalSessions)
	s.db.Model(&database.Session{}).Where("session_type = ? AND expires_at > ?", SessionTypeApp, now).Count(&st.AppSessions)
	s.db.Model(&database.AuditLog{}).Where("created_at >= ?", since).Count(&st.TotalAuditLogs)

	loginActions := []string{"login", "login_code", "login_passkey", "login_2fa", "login_2fa_passkey", "social_login", "miniapp_login", "device_flow_token"}
	s.db.Model(&database.AuditLog{}).
		Where("created_at >= ? AND action IN ?", since, loginActions).
		Count(&st.LoginCount)

	type actionCount struct {
		Action string
		N      int64
	}
	var counts []actionCount
	s.db.Model(&database.AuditLog{}).
		Select("action, count(*) as n").
		Where("created_at >= ? AND action IN ?", since, loginActions).
		Group("action").Scan(&counts)
	for _, c := range counts {
		st.LoginByMethod[c.Action] = c.N
	}

	// Top IP（仅统计登录类事件）
	var ipCounts []IPCount
	s.db.Model(&database.AuditLog{}).
		Select("ip_address as ip, count(*) as count").
		Where("created_at >= ? AND action IN ? AND ip_address != ''", since, loginActions).
		Group("ip_address").Order("count desc").Limit(10).Scan(&ipCounts)
	st.TopIPs = ipCounts

	s.db.Model(&database.AgentDelegation{}).
		Where("created_at >= ? AND status = ?", since, "denied").
		Count(&st.DeniedDelegations)
}

// ---------- 规则检测 ----------

// detectBruteForce：窗口内登录事件异常密集（同 IP 高频登录尝试关联的锁定用户激增）。
func (s *AIOpsService) detectBruteForce(since time.Time, report *OpsReport) {
	// 依据 1：当前处于锁定状态的用户数
	if report.Stats.LockedUsers > 0 {
		var users []database.User
		s.db.Select("id, username, failed_login_attempts, locked_until").
			Where("locked_until IS NOT NULL AND locked_until > ?", time.Now()).
			Limit(20).Find(&users)
		evidence := make([]map[string]interface{}, 0, len(users))
		for _, u := range users {
			evidence = append(evidence, map[string]interface{}{
				"username":            u.Username,
				"failed_login_attempts": u.FailedLoginAttempts,
			})
		}
		report.Findings = append(report.Findings, Finding{
			Rule:     "brute_force_lockout",
			Severity: "medium",
			Title:    fmt.Sprintf("%d 个账号因登录失败次数过多被锁定", report.Stats.LockedUsers),
			Description: "窗口内检测到账号触发登录失败锁定策略，可能存在口令爆破尝试。若同一批账号集中被锁，也可能是恶意批量试探。",
			Suggestions: []string{
				"在用户管理中检查这些账号的最近登录日志与来源 IP",
				"若确认是爆破，考虑收紧 rate_limit_auth 或封禁来源 IP",
				"提醒相关用户修改弱密码",
			},
			Evidence: map[string]interface{}{"users": evidence},
		})
	}

	// 依据 2：单一 IP 登录事件高频（>50 次/窗口）
	for _, ipc := range report.Stats.TopIPs {
		if ipc.Count > 50 {
			report.Findings = append(report.Findings, Finding{
				Rule:     "high_frequency_login_ip",
				Severity: "medium",
				Title:    fmt.Sprintf("IP %s 在窗口内触发 %d 次登录事件", ipc.IP, ipc.Count),
				Description: "单一 IP 的高频登录可能是共享出口（NAT/公司网关），也可能是自动化爆破或撞库脚本。",
				Suggestions: []string{
					"核对该 IP 的归属地与关联账号是否合理",
					"若为异常来源，可在审计日志中追踪其全部行为",
				},
				Evidence: map[string]interface{}{"ip": ipc.IP, "count": ipc.Count},
			})
		}
	}

	// 依据 3：单一 IP 认证失败激增（疑似撞库/暴力破解）
	var failIPCounts []IPCount
	s.db.Model(&database.AuditLog{}).
		Select("ip_address as ip, count(*) as count").
		Where("created_at >= ? AND action IN ? AND ip_address != ''", since, []string{"login_failed", "login_2fa_failed"}).
		Group("ip_address").
		Having("count(*) >= ?", 10).
		Order("count desc").
		Limit(10).
		Scan(&failIPCounts)
	for _, ipc := range failIPCounts {
		severity := "medium"
		if ipc.Count >= 20 {
			severity = "high"
		}
		report.Findings = append(report.Findings, Finding{
			Rule:     "credential_stuffing_ip",
			Severity: severity,
			Title:    fmt.Sprintf("IP %s 在窗口内连续触发 %d 次认证失败", ipc.IP, ipc.Count),
			Description: "单一来源 IP 短时间内产生大量密码错误或二次验证失败事件，存在跨账号撞库或暴力破解风险。",
			Suggestions: []string{
				"在审计日志中按该 IP 排查涉及的目标账号范围",
				"确认恶意来源后可在网关或防火墙层封禁该 IP",
				"保持自适应风控处于严格（strict）模式并推动高权限用户绑定通行密钥",
			},
			Evidence: map[string]interface{}{"ip": ipc.IP, "failed_count": ipc.Count},
		})
	}
}

// detectLockedUsers 已由 bruteForce 覆盖，占位保留扩展点。
func (s *AIOpsService) detectLockedUsers(report *OpsReport) { _ = report }

// detectSuspiciousIPs：登录来源 IP 数量异常多的用户（可能凭证泄露被多地使用）。
func (s *AIOpsService) detectSuspiciousIPs(since time.Time, report *OpsReport) {
	type userIPCount struct {
		UserID string
		N      int64
	}
	var rows []userIPCount
	s.db.Model(&database.AuditLog{}).
		Select("user_id, count(distinct ip_address) as n").
		Where("created_at >= ? AND action IN ? AND ip_address != ''", since,
			[]string{"login", "login_code", "login_passkey", "social_login"}).
		Group("user_id").Having("count(distinct ip_address) >= 3").
		Order("n desc").Limit(10).Scan(&rows)

	for _, row := range rows {
		var u database.User
		if err := s.db.Select("username").First(&u, "id = ?", row.UserID).Error; err != nil {
			continue
		}
		report.Findings = append(report.Findings, Finding{
			Rule:     "multi_ip_login",
			Severity: "medium",
			Title:    fmt.Sprintf("用户 @%s 在窗口内从 %d 个不同 IP 登录", u.Username, row.N),
			Description: "短时间内多 IP 登录可能意味着凭证被多人共享或已泄露（也可能只是用户切换网络）。",
			Suggestions: []string{
				"让用户核对活跃会话列表，下线不认识的设备",
				"建议用户开启两步验证并修改密码",
			},
			Evidence: map[string]interface{}{"username": u.Username, "distinct_ips": row.N},
		})
	}
}

// detectSessionAnomalies：会话劫持/超限清理等系统防御事件。
func (s *AIOpsService) detectSessionAnomalies(since time.Time, report *OpsReport) {
	type actionCount struct {
		Action string
		N      int64
	}
	var rows []actionCount
	s.db.Model(&database.AuditLog{}).
		Select("action, count(*) as n").
		Where("created_at >= ? AND action IN ?", since,
			[]string{"session_auto_revoke", "session_browser_changed"}).
		Group("action").Scan(&rows)

	for _, row := range rows {
		switch row.Action {
		case "session_auto_revoke":
			if row.N >= 5 {
				report.Findings = append(report.Findings, Finding{
					Rule:        "mass_session_revoke",
					Severity:    "low",
					Title:       fmt.Sprintf("窗口内 %d 次会话超限自动清理", row.N),
					Description: "大量会话被自动淘汰：门户主会话按全局 max_user_sessions 执行 FIFO 清理，应用独立会话按 (user_id, client_id) 独立限额并淘汰最近最久未活跃设备。",
					Suggestions: []string{"评估是否需要调高全局「最大活动会话数」或对应应用的「单用户最大独立会话数」配置"},
					Evidence:    map[string]interface{}{"count": row.N},
				})
			}
		case "session_browser_changed":
			if row.N >= 10 {
				report.Findings = append(report.Findings, Finding{
					Rule:        "frequent_browser_change",
					Severity:    "low",
					Title:       fmt.Sprintf("窗口内 %d 次会话浏览器指纹变更", row.N),
					Description: "浏览器指纹频繁变化可能是用户升级浏览器，也可能是会话凭证被跨环境重放的早期信号。",
					Suggestions: []string{"在安全日志中抽查这些事件对应的用户与 IP 是否一致"},
					Evidence:    map[string]interface{}{"count": row.N},
				})
			}
		}
	}
}

// detectAgentAnomalies：Agent 相关异常（委托被高频拒绝、设备流高频失败等）。
func (s *AIOpsService) detectAgentAnomalies(since time.Time, report *OpsReport) {
	if report.Stats.DeniedDelegations >= 3 {
		var rows []database.AgentDelegation
		s.db.Where("created_at >= ? AND status = ?", since, "denied").
			Order("created_at desc").Limit(5).Find(&rows)
		evidence := make([]map[string]interface{}, 0, len(rows))
		for _, d := range rows {
			evidence = append(evidence, map[string]interface{}{
				"client_id": d.ClientID,
				"action":    d.Action,
			})
		}
		report.Findings = append(report.Findings, Finding{
			Rule:        "agent_delegation_denied_spike",
			Severity:    "high",
			Title:       fmt.Sprintf("窗口内 %d 次 Agent 委托被用户拒绝", report.Stats.DeniedDelegations),
			Description: "委托被高频拒绝通常意味着某个 Agent 在滥用委托请求，或存在钓鱼式委托（诱导用户批准危险操作）。",
			Suggestions: []string{
				"核查涉事 client_id 对应的应用是否可信",
				"必要时在应用管理中禁用该应用",
			},
			Evidence: map[string]interface{}{"denied": report.Stats.DeniedDelegations, "recent": evidence},
		})
	}
}

// detectDormantAdmins：管理员账号长期未活跃（降低被盗用的暴露面）。
func (s *AIOpsService) detectDormantAdmins(report *OpsReport) {
	var admins []database.User
	s.db.Select("id, username, updated_at").Where("role = ?", "admin").Find(&admins)

	cutoff := time.Now().Add(-30 * 24 * time.Hour)
	dormant := make([]string, 0)
	for _, a := range admins {
		var lastLogin database.AuditLog
		err := s.db.Where("user_id = ? AND action IN ?", a.ID,
			[]string{"login", "login_code", "login_passkey", "login_2fa"}).
			Order("created_at desc").First(&lastLogin).Error
		if err != nil || lastLogin.CreatedAt.Before(cutoff) {
			dormant = append(dormant, a.Username)
		}
	}
	if len(dormant) > 0 {
		report.Findings = append(report.Findings, Finding{
			Rule:        "dormant_admin",
			Severity:    "low",
			Title:       fmt.Sprintf("%d 个管理员账号超过 30 天未登录", len(dormant)),
			Description: "长期不活跃的管理员账号是被盗用的隐性风险面（弱密码+无二次验证时尤其危险）。",
			Suggestions: []string{
				"确认这些账号是否仍需要管理员权限",
				"建议强制管理员开启两步验证（force_2fa_admin）",
			},
			Evidence: map[string]interface{}{"admins": dormant},
		})
	}
}

// ---------- 报告输出 ----------

// RenderMarkdown 把报告渲染为 Markdown（供前端展示与 LLM 上下文）。
func (r *OpsReport) RenderMarkdown() string {
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("# SSO 安全巡检报告\n\n"))
	sb.WriteString(fmt.Sprintf("- 生成时间：%s\n", r.GeneratedAt.Format("2006-01-02 15:04:05")))
	sb.WriteString(fmt.Sprintf("- 分析窗口：最近 %d 小时\n", r.WindowHours))
	sb.WriteString(fmt.Sprintf("- 健康评分：**%d / 100**\n\n", r.HealthScore))

	sb.WriteString("## 基础统计\n\n")
	sb.WriteString(fmt.Sprintf("| 指标 | 数值 |\n|---|---|\n"))
	sb.WriteString(fmt.Sprintf("| 用户总数 | %d |\n", r.Stats.TotalUsers))
	sb.WriteString(fmt.Sprintf("| 活跃用户 | %d |\n", r.Stats.ActiveUsers))
	sb.WriteString(fmt.Sprintf("| 锁定账号 | %d |\n", r.Stats.LockedUsers))
	sb.WriteString(fmt.Sprintf("| 活动会话 | %d（门户 %d / 应用独立 %d） |\n", r.Stats.ActiveSessions, r.Stats.PortalSessions, r.Stats.AppSessions))
	sb.WriteString(fmt.Sprintf("| 窗口内审计事件 | %d |\n", r.Stats.TotalAuditLogs))
	sb.WriteString(fmt.Sprintf("| 窗口内登录事件 | %d |\n\n", r.Stats.LoginCount))

	if len(r.Findings) == 0 {
		sb.WriteString("## 检测结果\n\n✅ 未发现异常，系统状态良好。\n")
		return sb.String()
	}

	sb.WriteString(fmt.Sprintf("## 检测结果（%d 项发现）\n\n", len(r.Findings)))
	for i, f := range r.Findings {
		emoji := map[string]string{"high": "🔴", "medium": "🟡", "low": "🔵"}[f.Severity]
		sb.WriteString(fmt.Sprintf("### %s %d. %s\n\n", emoji, i+1, f.Title))
		sb.WriteString(fmt.Sprintf("- 规则：`%s`　严重度：%s\n", f.Rule, f.Severity))
		sb.WriteString(fmt.Sprintf("- 说明：%s\n", f.Description))
		if len(f.Suggestions) > 0 {
			sb.WriteString("- 建议：\n")
			for _, s := range f.Suggestions {
				sb.WriteString(fmt.Sprintf("  - %s\n", s))
			}
		}
		if len(f.Evidence) > 0 {
			if ev, err := json.Marshal(f.Evidence); err == nil {
				sb.WriteString(fmt.Sprintf("- 证据：`%s`\n", string(ev)))
			}
		}
		sb.WriteString("\n")
	}
	return sb.String()
}

// ---------- 用户与日志查询工具（供 AI 助手工具集复用） ----------

// QueryUsers 按关键字（UUID/用户名/邮箱/手机号/昵称）模糊搜索用户，返回脱敏后的摘要。
func (s *AIOpsService) QueryUsers(keyword string, limit int) []map[string]interface{} {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	q := s.db.Model(&database.User{})
	if kw := strings.TrimSpace(keyword); kw != "" {
		like := "%" + strings.ToLower(kw) + "%"
		q = q.Where(
			"LOWER(id) LIKE ? OR LOWER(username) LIKE ? OR LOWER(email) LIKE ? OR LOWER(phone) LIKE ? OR LOWER(display_name) LIKE ?",
			like, like, like, like, like,
		)
	}
	var users []database.User
	q.Order("created_at desc").Limit(limit).Find(&users)

	out := make([]map[string]interface{}, 0, len(users))
	for _, u := range users {
		out = append(out, map[string]interface{}{
			"id":             u.ID,
			"username":       u.Username,
			"email":          auditMaskEmail(u.Email),
			"phone":          auditMaskPhone(u.Phone),
			"role":           u.Role,
			"is_active":      u.IsActive,
			"2fa_enabled":    u.TwoFactorEnabled,
			"locked":         u.LockedUntil != nil && time.Now().Before(*u.LockedUntil),
			"created_at":     u.CreatedAt,
		})
	}
	return out
}

// resolveUser 按 UUID、用户名、邮箱或手机号（大小写不敏感）解析目标用户。
func (s *AIOpsService) resolveUser(identifier string) (*database.User, bool) {
	ident := strings.TrimSpace(identifier)
	if ident == "" {
		return nil, false
	}
	var u database.User
	if err := s.db.Where("id = ?", ident).First(&u).Error; err == nil {
		return &u, true
	}
	if err := s.db.Where("LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?) OR phone = ?", ident, ident, ident).First(&u).Error; err == nil {
		return &u, true
	}
	return nil, false
}

// QueryAuditLogs 查询审计日志（可按用户/action 过滤）。
func (s *AIOpsService) QueryAuditLogs(userID, action string, limit int) []map[string]interface{} {
	return s.QueryAuditLogsFiltered(userID, action, "", limit)
}

// QueryAuditLogsFiltered 查询审计日志，支持按用户 ID/用户名、action 与来源 IP 过滤，并在结果中返回 user_id。
func (s *AIOpsService) QueryAuditLogsFiltered(userIDOrName, action, ipAddress string, limit int) []map[string]interface{} {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	q := s.db.Model(&database.AuditLog{})
	if uVal := strings.TrimSpace(userIDOrName); uVal != "" {
		if u, ok := s.resolveUser(uVal); ok {
			q = q.Where("user_id = ?", u.ID)
		} else {
			// 未命中活跃/现有用户表时仍按原值匹配，兼容已删除用户的历史 user_id UUID
			q = q.Where("user_id = ?", uVal)
		}
	}
	if act := strings.TrimSpace(action); act != "" {
		q = q.Where("action = ?", act)
	}
	if ip := strings.TrimSpace(ipAddress); ip != "" {
		q = q.Where("ip_address = ? OR ip_address LIKE ?", ip, ip+"%")
	}
	var logs []database.AuditLog
	q.Order("created_at desc").Limit(limit).Find(&logs)

	userIDSet := make(map[string]struct{}, len(logs))
	userIDs := make([]string, 0, len(logs))
	for _, l := range logs {
		if l.UserID == "" {
			continue
		}
		if _, exists := userIDSet[l.UserID]; !exists {
			userIDSet[l.UserID] = struct{}{}
			userIDs = append(userIDs, l.UserID)
		}
	}
	usernames := make(map[string]string, len(userIDs))
	if len(userIDs) > 0 {
		var users []database.User
		if err := s.db.Select("id, username").Where("id IN ?", userIDs).Find(&users).Error; err == nil {
			for _, u := range users {
				usernames[u.ID] = u.Username
			}
		}
	}

	out := make([]map[string]interface{}, 0, len(logs))
	for _, l := range logs {
		out = append(out, map[string]interface{}{
			"id":         l.ID,
			"user_id":    l.UserID,
			"username":   usernames[l.UserID],
			"action":     l.Action,
			"ip_address": l.IPAddress,
			"location":   l.Location,
			"metadata":   l.Metadata,
			"created_at": l.CreatedAt,
		})
	}
	return out
}

// QueryUserSessions 按门户会话与应用独立会话双轨分组查询指定用户的活跃会话（脱敏，不返回 token_hash）。
func (s *AIOpsService) QueryUserSessions(userID string) map[string]interface{} {
	return s.QuerySessions(userID, "")
}

// QuerySessions 支持按 user_id（UUID/用户名/邮箱/手机号）和/或 ip_address 查询全平台活跃双轨会话（不含 token_hash）。
func (s *AIOpsService) QuerySessions(userIDOrName, ipAddress string) map[string]interface{} {
	uidOrName := strings.TrimSpace(userIDOrName)
	ip := strings.TrimSpace(ipAddress)
	if uidOrName == "" && ip == "" {
		return map[string]interface{}{"error": "请至少提供 user_id（支持 UUID 或用户名）或 ip_address 参数"}
	}

	resolvedUID := ""
	resolvedUsername := ""
	if uidOrName != "" {
		if u, ok := s.resolveUser(uidOrName); ok {
			resolvedUID = u.ID
			resolvedUsername = u.Username
		} else {
			var orphanCount int64
			s.db.Model(&database.Session{}).
				Where("user_id = ? AND expires_at > ?", uidOrName, time.Now()).
				Count(&orphanCount)
			if orphanCount == 0 {
				return map[string]interface{}{
					"error": fmt.Sprintf("未找到与 %q 匹配的用户，请使用 search_users 确认用户名或 user_id", uidOrName),
				}
			}
			resolvedUID = uidOrName
		}
	}

	q := s.db.Where("expires_at > ?", time.Now())
	if resolvedUID != "" {
		q = q.Where("user_id = ?", resolvedUID)
	}
	if ip != "" {
		q = q.Where("ip_address = ? OR last_active_ip = ?", ip, ip)
	}

	var sessions []database.Session
	q.Order("last_active_at DESC").Find(&sessions)

	// 批量补齐会话归属用户名
	uidSet := make(map[string]struct{}, len(sessions))
	uids := make([]string, 0, len(sessions))
	for _, sess := range sessions {
		if sess.UserID == "" {
			continue
		}
		if _, exists := uidSet[sess.UserID]; !exists {
			uidSet[sess.UserID] = struct{}{}
			uids = append(uids, sess.UserID)
		}
	}
	usernames := make(map[string]string, len(uids))
	if resolvedUID != "" && resolvedUsername != "" {
		usernames[resolvedUID] = resolvedUsername
	}
	if len(uids) > 0 {
		var users []database.User
		if err := s.db.Select("id, username").Where("id IN ?", uids).Find(&users).Error; err == nil {
			for _, u := range users {
				usernames[u.ID] = u.Username
			}
		}
	}

	appsByClientID := map[string]database.Application{}
	var allApps []database.Application
	if err := s.db.Select("id, name, client_id, max_app_sessions_per_user").Find(&allApps).Error; err == nil {
		for _, a := range allApps {
			appsByClientID[a.ClientID] = a
		}
	}

	portalSessions := make([]map[string]interface{}, 0)
	type appGroup struct {
		ClientID    string                   `json:"client_id"`
		AppName     string                   `json:"app_name"`
		MaxSessions int                      `json:"max_sessions"`
		ActiveCount int                      `json:"active_count"`
		Sessions    []map[string]interface{} `json:"sessions"`
	}
	groupMap := map[string]*appGroup{}
	groupOrder := make([]string, 0)
	appCount := 0

	for _, sess := range sessions {
		sessType := SessionTypePortal
		if sess.SessionType == SessionTypeApp && sess.ClientID != "" {
			sessType = SessionTypeApp
		}
		item := map[string]interface{}{
			"id":             sess.ID,
			"user_id":        sess.UserID,
			"username":       usernames[sess.UserID],
			"session_type":   sessType,
			"ip_address":     sess.IPAddress,
			"last_active_ip": sess.LastActiveIP,
			"user_agent":     sess.UserAgent,
			"created_at":     sess.CreatedAt,
			"last_active_at": sess.LastActiveAt,
			"expires_at":     sess.ExpiresAt,
		}
		if sessType == SessionTypeApp {
			appCount++
			item["client_platform"] = sess.ClientPlatform
			grp, ok := groupMap[sess.ClientID]
			if !ok {
				app := appsByClientID[sess.ClientID]
				appName := app.Name
				if appName == "" {
					appName = sess.ClientID
				}
				grp = &appGroup{
					ClientID:    sess.ClientID,
					AppName:     appName,
					MaxSessions: app.MaxAppSessionsPerUser,
					Sessions:    make([]map[string]interface{}, 0),
				}
				groupMap[sess.ClientID] = grp
				groupOrder = append(groupOrder, sess.ClientID)
			}
			grp.Sessions = append(grp.Sessions, item)
			grp.ActiveCount = len(grp.Sessions)
		} else {
			portalSessions = append(portalSessions, item)
		}
	}

	appGroups := make([]*appGroup, 0, len(groupOrder))
	for _, cid := range groupOrder {
		appGroups = append(appGroups, groupMap[cid])
	}

	res := map[string]interface{}{
		"user_id":         resolvedUID,
		"portal_count":    len(portalSessions),
		"app_count":       appCount,
		"portal_sessions": portalSessions,
		"app_groups":      appGroups,
	}
	if resolvedUsername != "" {
		res["username"] = resolvedUsername
	}
	if ip != "" {
		res["ip_filter"] = ip
	}
	return res
}
