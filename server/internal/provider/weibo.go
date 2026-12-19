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
	weiboAuthURL     = "https://api.weibo.com/oauth2/authorize"
	weiboTokenURL    = "https://api.weibo.com/oauth2/access_token"
	weiboUserInfoURL = "https://api.weibo.com/2/users/show.json"
)

// WeiboProvider implements OAuth for Weibo.
type WeiboProvider struct {
	clientID     string
	clientSecret string
}

// NewWeiboProvider creates a new Weibo OAuth provider.
func NewWeiboProvider(clientID, clientSecret string) *WeiboProvider {
	return &WeiboProvider{
		clientID:     clientID,
		clientSecret: clientSecret,
	}
}

func (p *WeiboProvider) Name() string { return "weibo" }

func (p *WeiboProvider) GetAuthURL(state, redirectURI string) string {
	params := url.Values{
		"client_id":     {p.clientID},
		"redirect_uri":  {redirectURI},
		"response_type": {"code"},
		"state":         {state},
	}
	return weiboAuthURL + "?" + params.Encode()
}

func (p *WeiboProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	data := url.Values{
		"client_id":     {p.clientID},
		"client_secret": {p.clientSecret},
		"code":          {code},
		"redirect_uri":  {redirectURI},
		"grant_type":    {"authorization_code"},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, weiboTokenURL, strings.NewReader(data.Encode()))
	if err != nil {
		return nil, fmt.Errorf("create token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute token request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read token response: %w", err)
	}

	var result struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
		UID         string `json:"uid"`
		Error       string `json:"error"`
		ErrorCode   int    `json:"error_code"`
		ErrorDesc   string `json:"error_description"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("decode token response: %w", err)
	}
	if result.Error != "" {
		return nil, fmt.Errorf("weibo token error: %s - %s", result.Error, result.ErrorDesc)
	}

	return &TokenResponse{
		AccessToken: result.AccessToken,
		ExpiresIn:   result.ExpiresIn,
		UID:         result.UID,
	}, nil
}

func (p *WeiboProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	params := url.Values{
		"access_token": {token.AccessToken},
		"uid":          {token.UID},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, weiboUserInfoURL+"?"+params.Encode(), nil)
	if err != nil {
		return nil, fmt.Errorf("create userinfo request: %w", err)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute userinfo request: %w", err)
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

	if errCode, ok := data["error_code"]; ok {
		return nil, fmt.Errorf("weibo userinfo error: %v - %v", errCode, data["error"])
	}

	idStr := ParseSocialID(data["id"])
	name, _ := data["screen_name"].(string)
	avatar, _ := data["avatar_large"].(string)
	if avatar == "" {
		avatar, _ = data["profile_image_url"].(string)
	}

	return &UserInfo{
		ProviderUserID: idStr,
		Name:           name,
		AvatarURL:      avatar,
		RawData:        data,
	}, nil
}
