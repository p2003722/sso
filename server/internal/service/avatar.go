package service

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	// maxAvatarBytes 限制单张头像最大体积为 2MB，与 UploadAvatar 保持一致。
	maxAvatarBytes = 2 << 20
	// wechatExpiredPlaceholderSHA256 为微信头像过期后返回的 5093 字节「暂时无法查看」灰图指纹。
	wechatExpiredPlaceholderSHA256 = "1b8214ac4449461450d94a808d42e658d6aaac13581554e6776a8e2b83d75125"
)

// ErrAvatarPlaceholderImage 表示第三方返回的头像为已失效的占位灰图。
var ErrAvatarPlaceholderImage = errors.New("第三方头像为已失效占位图")

var (
	// avatarUploadDir 头像落盘目录，与现有 UploadAvatar / GenerateIdenticon 保持一致（支持测试覆盖）。
	avatarUploadDir = "./data/uploads"

	allowedAvatarMimeToExt = map[string]string{
		"image/jpeg": ".jpg",
		"image/png":  ".png",
		"image/gif":  ".gif",
		"image/webp": ".webp",
	}

	// avatarHTTPClient 用于下载第三方头像，内置 SSRF 拨号拦截与超时限制（支持测试替换）。
	avatarHTTPClient = newSafeAvatarHTTPClient()
)

var extraDisallowedCIDRs = func() []*net.IPNet {
	cidrs := []string{
		"100.64.0.0/10",   // CGNAT 及阿里云元数据网段（100.100.100.200）
		"198.18.0.0/15",   // 基准测试保留网段
		"192.0.0.0/24",    // IETF 协议保留网段
		"64:ff9b::/96",    // NAT64
		"fc00::/7",        // IPv6 ULA
	}
	var out []*net.IPNet
	for _, c := range cidrs {
		if _, n, err := net.ParseCIDR(c); err == nil {
			out = append(out, n)
		}
	}
	return out
}()

func isDisallowedAvatarIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsUnspecified() ||
		ip.IsMulticast() {
		return true
	}
	for _, n := range extraDisallowedCIDRs {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

// SetAvatarUploadDir 覆盖头像落盘目录（在服务启动期基于 config.DataDir() 调用）。
func SetAvatarUploadDir(dir string) {
	if strings.TrimSpace(dir) != "" {
		avatarUploadDir = dir
	}
}

// NewSafeOutboundHTTPClient 创建内置 SSRF 拨号拦截与多 IP 回退的出站 HTTP 客户端。
// blockPrivate 为 true 时拦截所有内网/回环/保留/云元数据地址；followRedirects 为 false 时禁止跟随重定向。
func NewSafeOutboundHTTPClient(timeout time.Duration, blockPrivate bool, followRedirects bool) *http.Client {
	dialer := &net.Dialer{
		Timeout:   5 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if !blockPrivate {
				return dialer.DialContext(ctx, network, addr)
			}
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, fmt.Errorf("无效的目标地址: %w", err)
			}
			if ip := net.ParseIP(host); ip != nil {
				if isDisallowedAvatarIP(ip) {
					return nil, fmt.Errorf("禁止访问内网或保留地址: %s", ip.String())
				}
				return dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			}

			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, fmt.Errorf("解析目标域名失败: %w", err)
			}
			if len(ips) == 0 {
				return nil, errors.New("目标域名未解析到有效地址")
			}
			for _, ipAddr := range ips {
				if isDisallowedAvatarIP(ipAddr.IP) {
					return nil, fmt.Errorf("禁止访问内网或保留地址: %s", ipAddr.IP.String())
				}
			}
			var lastErr error
			for _, ipAddr := range ips {
				conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ipAddr.IP.String(), port))
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
		MaxIdleConns:          10,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: timeout,
	}
	client := &http.Client{
		Timeout:   timeout,
		Transport: transport,
	}
	if !followRedirects {
		client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		}
	} else {
		client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return errors.New("重定向次数过多")
			}
			scheme := strings.ToLower(req.URL.Scheme)
			if scheme != "http" && scheme != "https" {
				return errors.New("重定向协议非法")
			}
			return nil
		}
	}
	return client
}

func newSafeAvatarHTTPClient() *http.Client {
	return NewSafeOutboundHTTPClient(8*time.Second, true, true)
}

// IsDefaultAvatarURL 判断给定头像 URL 是否属于系统默认/占位头像（空、旧内联 SVG 或 /uploads/avatar_*）。
func IsDefaultAvatarURL(avatarURL string) bool {
	trimmed := strings.TrimSpace(avatarURL)
	if trimmed == "" {
		return true
	}
	if strings.HasPrefix(trimmed, "data:image/svg+xml") {
		return true
	}
	if strings.HasPrefix(trimmed, "/uploads/avatar_") {
		return true
	}
	if IsExternalHTTPURL(trimmed) {
		if parsed, err := url.Parse(trimmed); err == nil {
			if strings.HasPrefix(parsed.Path, "/uploads/avatar_") {
				return true
			}
		}
	}
	return false
}

// IsExternalHTTPURL 判断给定地址是否为 HTTP 或 HTTPS 绝对 URL。
func IsExternalHTTPURL(rawURL string) bool {
	lower := strings.ToLower(strings.TrimSpace(rawURL))
	return strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")
}

// ExtractLocalUploadPath 若 rawURL 指向本地已存在的 /uploads/<安全文件名> 文件，则返回归一化后的相对路径。
func ExtractLocalUploadPath(rawURL string) (string, bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", false
	}

	rawPath := trimmed
	if IsExternalHTTPURL(trimmed) {
		parsed, err := url.Parse(trimmed)
		if err != nil {
			return "", false
		}
		rawPath = parsed.Path
	}

	if !strings.HasPrefix(rawPath, "/uploads/") {
		return "", false
	}
	filename := strings.TrimPrefix(rawPath, "/uploads/")
	if filename == "" || strings.Contains(filename, "/") || strings.Contains(filename, "\\") || strings.Contains(filename, "..") {
		return "", false
	}
	if path.Clean(filename) != filename {
		return "", false
	}

	diskPath := filepath.Join(avatarUploadDir, filename)
	info, err := os.Stat(diskPath)
	if err != nil || info.IsDir() {
		return "", false
	}
	return "/uploads/" + filename, true
}

// ValidateAvatarBytes 校验头像字节的非空、大小、魔数图片格式以及是否命中微信过期占位灰图。
func ValidateAvatarBytes(data []byte) (string, error) {
	if len(data) == 0 {
		return "", errors.New("头像文件内容为空")
	}
	if len(data) > maxAvatarBytes {
		return "", errors.New("头像文件大小超出 2MB 限制")
	}
	sampleLen := len(data)
	if sampleLen > 512 {
		sampleLen = 512
	}
	detectedType := http.DetectContentType(data[:sampleLen])
	ext, ok := allowedAvatarMimeToExt[detectedType]
	if !ok {
		return "", errors.New("不支持的图片格式，仅支持 JPEG、PNG、GIF、WebP")
	}

	sum := sha256.Sum256(data)
	if hex.EncodeToString(sum[:]) == wechatExpiredPlaceholderSHA256 {
		return "", ErrAvatarPlaceholderImage
	}
	return ext, nil
}

// SaveAvatarBytes 校验并按 UUID 规范将头像字节写入本地上传目录，返回相对路径 /uploads/<uuid>.<ext>。
func SaveAvatarBytes(data []byte) (string, error) {
	ext, err := ValidateAvatarBytes(data)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(avatarUploadDir, 0755); err != nil {
		return "", fmt.Errorf("创建头像目录失败: %w", err)
	}
	filename := uuid.New().String() + ext
	destPath := filepath.Join(avatarUploadDir, filename)
	if err := os.WriteFile(destPath, data, 0644); err != nil {
		return "", fmt.Errorf("写入头像文件失败: %w", err)
	}
	return "/uploads/" + filename, nil
}

// DecodeAvatarDataURL 解析并校验 data:image/...;base64,... 格式头像，返回原始图片字节与扩展名。
func DecodeAvatarDataURL(dataURL string) ([]byte, string, error) {
	trimmed := strings.TrimSpace(dataURL)
	if trimmed == "" {
		return nil, "", errors.New("头像数据不能为空")
	}
	commaIdx := strings.IndexByte(trimmed, ',')
	if commaIdx <= 0 {
		return nil, "", errors.New("头像数据格式无效")
	}
	header := strings.ToLower(trimmed[:commaIdx])
	if !strings.HasPrefix(header, "data:image/") || !strings.HasSuffix(header, ";base64") {
		return nil, "", errors.New("不支持的头像数据格式，仅支持 Base64 图片")
	}
	encoded := trimmed[commaIdx+1:]
	// 提前限制 Base64 文本长度（2MB 二进制 Base64 编码后约 2.79MB，允许少量换行空白）
	maxEncodedLen := base64.StdEncoding.EncodedLen(maxAvatarBytes) + 64
	if len(encoded) > maxEncodedLen {
		return nil, "", errors.New("头像文件大小超出 2MB 限制")
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, "", errors.New("头像数据 Base64 解码失败")
	}
	ext, err := ValidateAvatarBytes(data)
	if err != nil {
		return nil, "", err
	}
	return data, ext, nil
}

// SaveAvatarDataURL 解码 Data URL 格式头像并规范落盘到本地上传目录。
func SaveAvatarDataURL(dataURL string) (string, error) {
	data, _, err := DecodeAvatarDataURL(dataURL)
	if err != nil {
		return "", err
	}
	return SaveAvatarBytes(data)
}

// DownloadAndSaveRemoteAvatar 下载远程第三方头像并规范落盘到本地上传目录。
// 若传入路径已指向本地有效自定义头像则直接幂等复用；若为默认几何头像则返回空串。
func DownloadAndSaveRemoteAvatar(rawURL string) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", nil
	}

	if localPath, ok := ExtractLocalUploadPath(trimmed); ok {
		if IsDefaultAvatarURL(localPath) {
			return "", nil
		}
		return localPath, nil
	}

	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("头像地址格式无效: %w", err)
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", errors.New("仅支持通过 HTTP/HTTPS 下载第三方头像")
	}

	req, err := http.NewRequest(http.MethodGet, trimmed, nil)
	if err != nil {
		return "", fmt.Errorf("构建头像下载请求失败: %w", err)
	}
	req.Header.Set("User-Agent", "SSO-Portal-AvatarFetcher/1.0")
	req.Header.Set("Accept", "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8")

	resp, err := avatarHTTPClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("下载第三方头像失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("下载第三方头像返回异常状态码: %d", resp.StatusCode)
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxAvatarBytes+1))
	if err != nil {
		return "", fmt.Errorf("读取第三方头像内容失败: %w", err)
	}
	if len(data) > maxAvatarBytes {
		return "", errors.New("第三方头像大小超出 2MB 限制")
	}

	return SaveAvatarBytes(data)
}

// LocalizeSocialAvatar 将第三方头像 URL 转为本地 /uploads/<uuid>.<ext> 路径。
// 下载失败、格式不合法或命中微信过期占位图时记录日志并返回空串（绝不返回外链 URL，也不阻断登录主流程）。
func LocalizeSocialAvatar(rawURL string) string {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return ""
	}
	localPath, err := DownloadAndSaveRemoteAvatar(trimmed)
	if err != nil {
		log.Printf("[AVATAR] 本地化第三方头像失败，已跳过外链存储: %v", err)
		return ""
	}
	return localPath
}
