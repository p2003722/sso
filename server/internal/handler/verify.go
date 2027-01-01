package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"sso-server/internal/database"

	"github.com/go-chi/chi/v5"
	"gorm.io/gorm"
)

const (
	// SettingWellKnownAssetLinks 存储 Android Digital Asset Links (assetlinks.json) 内容
	SettingWellKnownAssetLinks = "well_known_assetlinks_json"
	// SettingWellKnownAASA 存储 iOS Universal Links (apple-app-site-association) 内容
	SettingWellKnownAASA = "well_known_apple_app_site_association"
)

var validVerifyFilename = regexp.MustCompile(`^[a-zA-Z0-9_-]+\.txt$`)

// VerifyHandler handles domain verification txt files and admin management.
type VerifyHandler struct {
	db *gorm.DB
}

// NewVerifyHandler creates a new VerifyHandler.
func NewVerifyHandler(db *gorm.DB) *VerifyHandler {
	return &VerifyHandler{db: db}
}

// HandleVerifyFile serves domain verification text files (e.g. GET /MP_verify_xxxx.txt).
func (h *VerifyHandler) HandleVerifyFile(w http.ResponseWriter, r *http.Request) {
	filename := chi.URLParam(r, "filename")
	if !validVerifyFilename.MatchString(filename) {
		http.NotFound(w, r)
		return
	}

	// 1. Try fetching from dynamic system settings in database
	var setting database.SystemSetting
	dbKey := "wechat_verify_" + filename
	if err := h.db.WithContext(r.Context()).First(&setting, "key = ?", dbKey).Error; err == nil && setting.Value != "" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		w.Write([]byte(setting.Value))
		return
	}

	// 2. Try fallback to physical local static directories (derived from DATABASE_PATH if set)
	dataDir := "./data"
	if envDB := strings.TrimSpace(os.Getenv("DATABASE_PATH")); envDB != "" && envDB != ":memory:" && !strings.Contains(envDB, "mode=memory") {
		if d := filepath.Dir(envDB); d != "" && d != "." {
			dataDir = d
		}
	}
	searchDirs := []string{
		filepath.Join(dataDir, "verify"),
		filepath.Join(dataDir, "uploads"),
		dataDir,
		"./public",
	}

	for _, dir := range searchDirs {
		targetPath := filepath.Join(dir, filename)
		// Prevent path traversal
		if rel, err := filepath.Rel(dir, targetPath); err == nil && !strings.HasPrefix(rel, "..") {
			if data, err := os.ReadFile(targetPath); err == nil {
				w.Header().Set("Content-Type", "text/plain; charset=utf-8")
				w.WriteHeader(http.StatusOK)
				w.Write(data)
				return
			}
		}
	}

	http.NotFound(w, r)
}

// ListDomainVerifications handles GET /api/admin/domain-verifications.
func (h *VerifyHandler) ListDomainVerifications(w http.ResponseWriter, r *http.Request) {
	var settings []database.SystemSetting
	if err := h.db.WithContext(r.Context()).Where("key LIKE ?", "wechat_verify_%").Find(&settings).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "获取域名核验文件列表失败"})
		return
	}

	type VerificationItem struct {
		Filename string `json:"filename"`
		Content  string `json:"content"`
	}

	list := make([]VerificationItem, 0, len(settings))
	for _, s := range settings {
		filename := strings.TrimPrefix(s.Key, "wechat_verify_")
		list = append(list, VerificationItem{
			Filename: filename,
			Content:  s.Value,
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"verifications": list,
	})
}

// SetDomainVerification handles POST /api/admin/domain-verifications.
func (h *VerifyHandler) SetDomainVerification(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Filename string `json:"filename"`
		Content  string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体格式无效"})
		return
	}

	req.Filename = strings.TrimSpace(req.Filename)
	req.Content = strings.TrimSpace(req.Content)

	if !validVerifyFilename.MatchString(req.Filename) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "文件名格式无效，必须为包含字母、数字、下划线且以 .txt 结尾的文件名"})
		return
	}

	if req.Content == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "校验内容不能为空"})
		return
	}

	dbKey := "wechat_verify_" + req.Filename
	var setting database.SystemSetting
	err := h.db.WithContext(r.Context()).First(&setting, "key = ?", dbKey).Error
	if err != nil && err != gorm.ErrRecordNotFound {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "数据库查询失败"})
		return
	}

	if err == gorm.ErrRecordNotFound {
		setting = database.SystemSetting{
			Key:   dbKey,
			Value: req.Content,
		}
		if err := h.db.WithContext(r.Context()).Create(&setting).Error; err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "保存核验文件失败"})
			return
		}
	} else {
		if err := h.db.WithContext(r.Context()).Model(&setting).Update("value", req.Content).Error; err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "更新核验文件失败"})
			return
		}
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "域名核验文件配置成功"})
}

// DeleteDomainVerification handles DELETE /api/admin/domain-verifications/{filename}.
func (h *VerifyHandler) DeleteDomainVerification(w http.ResponseWriter, r *http.Request) {
	filename := chi.URLParam(r, "filename")
	if !validVerifyFilename.MatchString(filename) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "文件名无效"})
		return
	}

	dbKey := "wechat_verify_" + filename
	if err := h.db.WithContext(r.Context()).Delete(&database.SystemSetting{}, "key = ?", dbKey).Error; err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "删除核验配置失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"message": "域名核验文件删除成功"})
}

func (h *VerifyHandler) getSettingValue(ctx context.Context, key string) (string, error) {
	var setting database.SystemSetting
	err := h.db.WithContext(ctx).First(&setting, "key = ?", key).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return setting.Value, nil
}

func (h *VerifyHandler) serveWellKnownJSON(w http.ResponseWriter, r *http.Request, dbKey string) {
	val, err := h.getSettingValue(r.Context(), dbKey)
	if err != nil || strings.TrimSpace(val) == "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=300")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(val))
}

// HandleAssetLinks 提供 GET /.well-known/assetlinks.json，用于 Android App Links 与 Credential Manager 域名关联校验。
func (h *VerifyHandler) HandleAssetLinks(w http.ResponseWriter, r *http.Request) {
	h.serveWellKnownJSON(w, r, SettingWellKnownAssetLinks)
}

// HandleAppleAppSiteAssociation 提供 GET /.well-known/apple-app-site-association，用于 iOS Universal Links 域名关联校验。
func (h *VerifyHandler) HandleAppleAppSiteAssociation(w http.ResponseWriter, r *http.Request) {
	h.serveWellKnownJSON(w, r, SettingWellKnownAASA)
}

// GetAppLinksConfig 处理 GET /api/admin/app-links，返回移动端应用关联文件当前配置。
func (h *VerifyHandler) GetAppLinksConfig(w http.ResponseWriter, r *http.Request) {
	assetlinks, err := h.getSettingValue(r.Context(), SettingWellKnownAssetLinks)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取 assetlinks.json 配置失败"})
		return
	}
	aasa, err := h.getSettingValue(r.Context(), SettingWellKnownAASA)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "读取 apple-app-site-association 配置失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{
		"assetlinks_json":            assetlinks,
		"apple_app_site_association": aasa,
	})
}

func saveOrDeleteWellKnownSetting(tx *gorm.DB, key, val string) error {
	if val == "" {
		return tx.Delete(&database.SystemSetting{}, "key = ?", key).Error
	}
	var setting database.SystemSetting
	err := tx.First(&setting, "key = ?", key).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		setting = database.SystemSetting{
			Key:       key,
			Value:     val,
			UpdatedAt: time.Now(),
		}
		return tx.Create(&setting).Error
	}
	if err != nil {
		return err
	}
	return tx.Model(&setting).Updates(map[string]interface{}{
		"value":      val,
		"updated_at": time.Now(),
	}).Error
}

// UpdateAppLinksConfig 处理 PUT /api/admin/app-links，校验并保存 Android/iOS 应用关联文件（传空串即停用）。
func (h *VerifyHandler) UpdateAppLinksConfig(w http.ResponseWriter, r *http.Request) {
	var req struct {
		AssetLinksJSON          string `json:"assetlinks_json"`
		AppleAppSiteAssociation string `json:"apple_app_site_association"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体格式无效"})
		return
	}

	assetlinks := strings.TrimSpace(req.AssetLinksJSON)
	aasa := strings.TrimSpace(req.AppleAppSiteAssociation)

	if assetlinks != "" {
		var arr []interface{}
		if err := json.Unmarshal([]byte(assetlinks), &arr); err != nil || arr == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "assetlinks.json 必须是合法的 JSON 数组"})
			return
		}
	}

	if aasa != "" {
		var obj map[string]interface{}
		if err := json.Unmarshal([]byte(aasa), &obj); err != nil || obj == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "apple-app-site-association 必须是合法的 JSON 对象"})
			return
		}
	}

	err := h.db.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if err := saveOrDeleteWellKnownSetting(tx, SettingWellKnownAssetLinks, assetlinks); err != nil {
			return err
		}
		return saveOrDeleteWellKnownSetting(tx, SettingWellKnownAASA, aasa)
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "保存移动端应用关联配置失败"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{
		"message":                    "移动端应用关联配置保存成功",
		"assetlinks_json":            assetlinks,
		"apple_app_site_association": aasa,
	})
}
