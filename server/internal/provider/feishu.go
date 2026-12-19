package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
)

const (
	feishuAuthURL     = "https://open.feishu.cn/open-apis/authen/v1/index"
	feishuTokenURL    = "https://open.feishu.cn/open-apis/authen/v2/oauth/token"
	feishuUserInfoURL = "https://open.feishu.cn/open-apis/authen/v1/user_info"
)

type FeishuProvider struct {
	clientID     string
	clientSecret string
}

func NewFeishuProvider(clientID, clientSecret string) *FeishuProvider {
	return &FeishuProvider{
		clientID:     clientID,
		clientSecret: clientSecret,
	}
}

func (p *FeishuProvider) Name() string { return "feishu" }

func (p *FeishuProvider) GetAuthURL(state, redirectURI string) string {
	params := url.Values{
		"app_id":       {p.clientID},
		"redirect_uri": {redirectURI},
		"state":        {state},
	}
	return feishuAuthURL + "?" + params.Encode()
}

func (p *FeishuProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	payload := map[string]string{
		"grant_type":    "authorization_code",
		"client_id":     p.clientID,
		"client_secret": p.clientSecret,
		"code":          code,
		"redirect_uri":  redirectURI,
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal token payload: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, feishuTokenURL, bytes.NewBuffer(bodyBytes))
	if err != nil {
		return nil, fmt.Errorf("create token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute token request: %w", err)
	}
	defer resp.Body.Close()

	var result struct {
		Code         int    `json:"code"`
		Msg          string `json:"msg"`
		AccessToken  string `json:"access_token"`
		TokenType    string `json:"token_type"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
	}

	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, fmt.Errorf("decode token response: %w", err)
	}

	if result.Code != 0 {
		return nil, fmt.Errorf("feishu token error: %d - %s", result.Code, result.Msg)
	}

	return &TokenResponse{
		AccessToken:  result.AccessToken,
		TokenType:    result.TokenType,
		RefreshToken: result.RefreshToken,
		ExpiresIn:    result.ExpiresIn,
	}, nil
}

func (p *FeishuProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, feishuUserInfoURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create user info request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+token.AccessToken)
	req.Header.Set("Accept", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute user info request: %w", err)
	}
	defer resp.Body.Close()

	var result struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			Name      string `json:"name"`
			AvatarURL string `json:"avatar_url"`
			Email     string `json:"email"`
			UserID    string `json:"user_id"`
			UnionID   string `json:"union_id"`
		} `json:"data"`
	}

	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, fmt.Errorf("decode user info response: %w", err)
	}

	if result.Code != 0 {
		return nil, fmt.Errorf("feishu user info error: %d - %s", result.Code, result.Msg)
	}

	userID := result.Data.UnionID
	if userID == "" {
		userID = result.Data.UserID
	}

	return &UserInfo{
		ProviderUserID: userID,
		Email:          result.Data.Email,
		Name:           result.Data.Name,
		AvatarURL:      result.Data.AvatarURL,
		RawData: map[string]interface{}{
			"name":       result.Data.Name,
			"avatar_url": result.Data.AvatarURL,
			"email":      result.Data.Email,
			"user_id":    result.Data.UserID,
			"union_id":   result.Data.UnionID,
		},
	}, nil
}
