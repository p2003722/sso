package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

const (
	wechatAuthURL     = "https://open.weixin.qq.com/connect/qrconnect"
	wechatTokenURL    = "https://api.weixin.qq.com/sns/oauth2/access_token"
	wechatUserInfoURL = "https://api.weixin.qq.com/sns/userinfo"
)

// WeChatProvider implements OAuth for WeChat.
type WeChatProvider struct {
	appID     string
	appSecret string
}

// NewWeChatProvider creates a new WeChat OAuth provider.
func NewWeChatProvider(appID, appSecret string) *WeChatProvider {
	return &WeChatProvider{
		appID:     appID,
		appSecret: appSecret,
	}
}

func (p *WeChatProvider) Name() string { return "wechat" }

func (p *WeChatProvider) GetAuthURL(state, redirectURI string) string {
	params := url.Values{
		"appid":         {p.appID},
		"redirect_uri":  {redirectURI},
		"response_type": {"code"},
		"scope":         {"snsapi_login"},
		"state":         {state},
	}
	return wechatAuthURL + "?" + params.Encode() + "#wechat_redirect"
}

func (p *WeChatProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	params := url.Values{
		"appid":      {p.appID},
		"secret":     {p.appSecret},
		"code":       {code},
		"grant_type": {"authorization_code"},
	}

	reqURL := wechatTokenURL + "?" + params.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create token request: %w", err)
	}

	resp, err := oauthHTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute token request: %w", redactErr(err))
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read token response: %w", err)
	}

	var result struct {
		AccessToken  string `json:"access_token"`
		ExpiresIn    int    `json:"expires_in"`
		RefreshToken string `json:"refresh_token"`
		OpenID       string `json:"openid"`
		Scope        string `json:"scope"`
		UnionID      string `json:"unionid"`
		ErrCode      int    `json:"errcode"`
		ErrMsg       string `json:"errmsg"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("decode token response: %w", err)
	}
	if result.ErrCode != 0 {
		return nil, fmt.Errorf("wechat token error: %d - %s", result.ErrCode, result.ErrMsg)
	}

	return &TokenResponse{
		AccessToken:  result.AccessToken,
		RefreshToken: result.RefreshToken,
		ExpiresIn:    result.ExpiresIn,
		OpenID:       result.OpenID,
		UID:          result.UnionID,
	}, nil
}

func (p *WeChatProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	params := url.Values{
		"access_token": {token.AccessToken},
		"openid":       {token.OpenID},
		"lang":         {"zh_CN"},
	}

	reqURL := wechatUserInfoURL + "?" + params.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create userinfo request: %w", err)
	}

	resp, err := oauthHTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute userinfo request: %w", redactErr(err))
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read userinfo response: %w", err)
	}

	var data map[string]interface{}
	if err := json.Unmarshal(body, &data); err != nil {
		return nil, fmt.Errorf("decode userinfo: %w", err)
	}

	if errCode, ok := data["errcode"]; ok {
		if code, ok := errCode.(float64); ok && code != 0 {
			return nil, fmt.Errorf("wechat userinfo error: %v - %v", errCode, data["errmsg"])
		}
	}

	// Use unionid as the user ID for cross-app identity
	userID, _ := data["unionid"].(string)
	if userID == "" {
		userID, _ = data["openid"].(string)
	}
	nickname, _ := data["nickname"].(string)
	if nickname == "" {
		nickname = "微信用户"
	}
	avatar, _ := data["headimgurl"].(string)
	if strings.HasPrefix(avatar, "http://") {
		avatar = "https://" + strings.TrimPrefix(avatar, "http://")
	}

	return &UserInfo{
		ProviderUserID: userID,
		Name:           nickname,
		AvatarURL:      avatar,
		RawData:        data,
	}, nil
}

// wechatTokenURLBuilder is unused; kept for potential refresh token flow.
func wechatRefreshURL(appID, refreshToken string) string {
	params := url.Values{
		"appid":         {appID},
		"grant_type":    {"refresh_token"},
		"refresh_token": {refreshToken},
	}
	return strings.Replace(wechatTokenURL, "access_token", "refresh_token", 1) + "?" + params.Encode()
}
