package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

const (
	qqAuthURL     = "https://graph.qq.com/oauth2.0/authorize"
	qqTokenURL    = "https://graph.qq.com/oauth2.0/token"
	qqOpenIDURL   = "https://graph.qq.com/oauth2.0/me"
	qqUserInfoURL = "https://graph.qq.com/user/get_user_info"
)

// QQProvider implements the 4-step QQ OAuth flow.
type QQProvider struct {
	clientID     string
	clientSecret string
}

// NewQQProvider creates a new QQ OAuth provider.
func NewQQProvider(clientID, clientSecret string) *QQProvider {
	return &QQProvider{
		clientID:     clientID,
		clientSecret: clientSecret,
	}
}

func (p *QQProvider) Name() string { return "qq" }

func (p *QQProvider) GetAuthURL(state, redirectURI string) string {
	params := url.Values{
		"client_id":     {p.clientID},
		"redirect_uri":  {redirectURI},
		"response_type": {"code"},
		"scope":         {"get_user_info"},
		"state":         {state},
	}
	return qqAuthURL + "?" + params.Encode()
}

func (p *QQProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	// Step 1: Exchange code for access token
	params := url.Values{
		"client_id":     {p.clientID},
		"client_secret": {p.clientSecret},
		"code":          {code},
		"redirect_uri":  {redirectURI},
		"grant_type":    {"authorization_code"},
		"fmt":           {"json"},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, qqTokenURL+"?"+params.Encode(), nil)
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

	var tokenResult struct {
		AccessToken  string      `json:"access_token"`
		ExpiresIn    interface{} `json:"expires_in"`
		RefreshToken string      `json:"refresh_token"`
		Error        int         `json:"error"`
		ErrorDesc    string      `json:"error_description"`
	}

	if err := json.Unmarshal(body, &tokenResult); err != nil {
		// QQ sometimes returns URL-encoded format
		vals, parseErr := url.ParseQuery(string(body))
		if parseErr != nil {
			return nil, fmt.Errorf("decode token response: %w", err)
		}
		if errCodeStr := vals.Get("error"); errCodeStr != "" {
			var errCode int
			fmt.Sscanf(errCodeStr, "%d", &errCode)
			return nil, fmt.Errorf("qq token error: %d - %s", errCode, vals.Get("error_description"))
		}
		tokenResult.AccessToken = vals.Get("access_token")
		tokenResult.RefreshToken = vals.Get("refresh_token")
	}
	if tokenResult.Error != 0 {
		return nil, fmt.Errorf("qq token error: %d - %s", tokenResult.Error, tokenResult.ErrorDesc)
	}
	if tokenResult.AccessToken == "" {
		return nil, fmt.Errorf("empty access token in response: %s", string(body))
	}

	// Step 2: Get OpenID
	openID, err := p.getOpenID(ctx, tokenResult.AccessToken)
	if err != nil {
		return nil, fmt.Errorf("get openid: %w", err)
	}

	var expiresInInt int
	if tokenResult.ExpiresIn != nil {
		switch v := tokenResult.ExpiresIn.(type) {
		case float64:
			expiresInInt = int(v)
		case string:
			var val int
			fmt.Sscanf(v, "%d", &val)
			expiresInInt = val
		case int:
			expiresInInt = v
		}
	}

	return &TokenResponse{
		AccessToken:  tokenResult.AccessToken,
		RefreshToken: tokenResult.RefreshToken,
		ExpiresIn:    expiresInInt,
		OpenID:       openID,
	}, nil
}

func (p *QQProvider) getOpenID(ctx context.Context, accessToken string) (string, error) {
	params := url.Values{
		"access_token": {accessToken},
		"fmt":          {"json"},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, qqOpenIDURL+"?"+params.Encode(), nil)
	if err != nil {
		return "", redactErr(err)
	}

	resp, err := oauthHTTPClient.Do(req)
	if err != nil {
		return "", redactErr(err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", err
	}

	// QQ returns: callback( {"client_id":"...","openid":"..."} );
	// With fmt=json it should return JSON, but handle JSONP fallback
	bodyStr := strings.TrimSpace(string(body))
	re := regexp.MustCompile(`\{.*\}`)
	jsonStr := re.FindString(bodyStr)
	if jsonStr == "" {
		return "", fmt.Errorf("no JSON in openid response: %s", bodyStr)
	}

	var result struct {
		ClientID string `json:"client_id"`
		OpenID   string `json:"openid"`
		Error    int    `json:"error"`
		ErrorDesc string `json:"error_description"`
	}
	if err := json.Unmarshal([]byte(jsonStr), &result); err != nil {
		return "", fmt.Errorf("decode openid response: %w", err)
	}
	if result.Error != 0 {
		return "", fmt.Errorf("qq openid error: %d - %s", result.Error, result.ErrorDesc)
	}

	return result.OpenID, nil
}

func (p *QQProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	params := url.Values{
		"access_token":       {token.AccessToken},
		"oauth_consumer_key": {p.clientID},
		"openid":             {token.OpenID},
		"format":             {"json"},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, qqUserInfoURL+"?"+params.Encode(), nil)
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

	ret, _ := data["ret"].(float64)
	if ret != 0 {
		msg, _ := data["msg"].(string)
		return nil, fmt.Errorf("qq userinfo error: %v - %s", ret, msg)
	}

	nickname, _ := data["nickname"].(string)
	avatar, _ := data["figureurl_qq_2"].(string)
	if avatar == "" {
		avatar, _ = data["figureurl_qq_1"].(string)
	}

	return &UserInfo{
		ProviderUserID: token.OpenID,
		Name:           nickname,
		AvatarURL:      avatar,
		RawData:        data,
	}, nil
}
