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
	wechatMPAuthURL     = "https://open.weixin.qq.com/connect/oauth2/authorize"
	wechatMPTokenURL    = "https://api.weixin.qq.com/sns/oauth2/access_token"
	wechatMPUserInfoURL = "https://api.weixin.qq.com/sns/userinfo"
)

// WeChatMPProvider implements OAuth for WeChat Official Account (Mobile/Service Account).
type WeChatMPProvider struct {
	appID     string
	appSecret string
}

// NewWeChatMPProvider creates a new WeChat MP OAuth provider.
func NewWeChatMPProvider(appID, appSecret string) *WeChatMPProvider {
	return &WeChatMPProvider{
		appID:     appID,
		appSecret: appSecret,
	}
}

func (p *WeChatMPProvider) Name() string { return "wechat_mp" }

func (p *WeChatMPProvider) GetAuthURL(state, redirectURI string) string {
	params := url.Values{
		"appid":         {p.appID},
		"redirect_uri":  {redirectURI},
		"response_type": {"code"},
		"scope":         {"snsapi_userinfo"},
		"state":         {state},
	}
	return wechatMPAuthURL + "?" + params.Encode() + "#wechat_redirect"
}

func (p *WeChatMPProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	params := url.Values{
		"appid":      {p.appID},
		"secret":     {p.appSecret},
		"code":       {code},
		"grant_type": {"authorization_code"},
	}

	reqURL := wechatMPTokenURL + "?" + params.Encode()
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
		return nil, fmt.Errorf("wechat mp token error: %d - %s", result.ErrCode, result.ErrMsg)
	}

	return &TokenResponse{
		AccessToken:  result.AccessToken,
		RefreshToken: result.RefreshToken,
		ExpiresIn:    result.ExpiresIn,
		OpenID:       result.OpenID,
		UID:          result.UnionID,
	}, nil
}

func (p *WeChatMPProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	params := url.Values{
		"access_token": {token.AccessToken},
		"openid":       {token.OpenID},
		"lang":         {"zh_CN"},
	}

	reqURL := wechatMPUserInfoURL + "?" + params.Encode()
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

	// In case snsapi_base is used or userinfo API returns 48001/scope error, fallback gracefully
	if errCode, ok := data["errcode"]; ok {
		if code, ok := errCode.(float64); ok && code != 0 {
			// If userinfo API fails (e.g. 48001 api unauthorized under snsapi_base), fallback to token IDs
			fallbackID := token.UID
			if fallbackID == "" {
				fallbackID = token.OpenID
			}
			if fallbackID != "" {
				return &UserInfo{
					ProviderUserID: fallbackID,
					Name:           "微信用户",
					AvatarURL:      "",
					RawData:        map[string]interface{}{"openid": token.OpenID, "unionid": token.UID},
				}, nil
			}
			return nil, fmt.Errorf("wechat mp userinfo error: %v - %v", errCode, data["errmsg"])
		}
	}

	// Use unionid as the primary provider user ID for mapping cross-app identities
	userID, _ := data["unionid"].(string)
	if userID == "" && token.UID != "" {
		userID = token.UID
	}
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
