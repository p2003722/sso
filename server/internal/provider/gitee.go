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
	giteeAuthURL     = "https://gitee.com/oauth/authorize"
	giteeTokenURL    = "https://gitee.com/oauth/token"
	giteeUserInfoURL = "https://gitee.com/api/v5/user"
)

// GiteeProvider implements OAuth for Gitee.
type GiteeProvider struct {
	clientID     string
	clientSecret string
}

// NewGiteeProvider creates a new Gitee OAuth provider.
func NewGiteeProvider(clientID, clientSecret string) *GiteeProvider {
	return &GiteeProvider{
		clientID:     clientID,
		clientSecret: clientSecret,
	}
}

func (p *GiteeProvider) Name() string { return "gitee" }

func (p *GiteeProvider) GetAuthURL(state, redirectURI string) string {
	params := url.Values{
		"client_id":     {p.clientID},
		"redirect_uri":  {redirectURI},
		"response_type": {"code"},
		"scope":         {"user_info"},
		"state":         {state},
	}
	return giteeAuthURL + "?" + params.Encode()
}

func (p *GiteeProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	data := url.Values{
		"client_id":     {p.clientID},
		"client_secret": {p.clientSecret},
		"code":          {code},
		"redirect_uri":  {redirectURI},
		"grant_type":    {"authorization_code"},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, giteeTokenURL, strings.NewReader(data.Encode()))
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
		AccessToken  string `json:"access_token"`
		TokenType    string `json:"token_type"`
		ExpiresIn    int    `json:"expires_in"`
		RefreshToken string `json:"refresh_token"`
		Error        string `json:"error"`
		ErrorDesc    string `json:"error_description"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("decode token response: %w", err)
	}
	if result.Error != "" {
		return nil, fmt.Errorf("gitee token error: %s - %s", result.Error, result.ErrorDesc)
	}

	return &TokenResponse{
		AccessToken:  result.AccessToken,
		TokenType:    result.TokenType,
		RefreshToken: result.RefreshToken,
		ExpiresIn:    result.ExpiresIn,
	}, nil
}

func (p *GiteeProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	params := url.Values{
		"access_token": {token.AccessToken},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, giteeUserInfoURL+"?"+params.Encode(), nil)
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

	idVal := ParseSocialID(data["id"])
	name, _ := data["login"].(string)
	displayName, _ := data["name"].(string)
	if displayName != "" {
		name = displayName
	}
	avatar, _ := data["avatar_url"].(string)
	email, _ := data["email"].(string)

	return &UserInfo{
		ProviderUserID: idVal,
		Email:          email,
		Name:           name,
		AvatarURL:      avatar,
		RawData:        data,
	}, nil
}
