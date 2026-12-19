package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

const (
	gitlabAuthURL     = "https://gitlab.com/oauth/authorize"
	gitlabTokenURL    = "https://gitlab.com/oauth/token"
	gitlabUserInfoURL = "https://gitlab.com/api/v4/user"
)

type GitLabProvider struct {
	clientID     string
	clientSecret string
}

func NewGitLabProvider(clientID, clientSecret string) *GitLabProvider {
	return &GitLabProvider{
		clientID:     clientID,
		clientSecret: clientSecret,
	}
}

func (p *GitLabProvider) Name() string { return "gitlab" }

func (p *GitLabProvider) GetAuthURL(state, redirectURI string) string {
	var verifier string
	if parts := strings.Split(state, ":"); len(parts) >= 3 {
		verifier = parts[2]
	}
	if verifier == "" {
		verifier = GeneratePKCEVerifier()
	}
	challenge := GeneratePKCEChallenge(verifier)

	params := url.Values{
		"client_id":             {p.clientID},
		"redirect_uri":          {redirectURI},
		"response_type":         {"code"},
		"scope":                 {"read_user"},
		"state":                 {state},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
	}
	return gitlabAuthURL + "?" + params.Encode()
}

func (p *GitLabProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	verifier, _ := ctx.Value("code_verifier").(string)

	data := url.Values{
		"client_id":     {p.clientID},
		"client_secret": {p.clientSecret},
		"code":          {code},
		"grant_type":    {"authorization_code"},
		"redirect_uri":  {redirectURI},
	}
	if verifier != "" {
		data.Set("code_verifier", verifier)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, gitlabTokenURL, strings.NewReader(data.Encode()))
	if err != nil {
		return nil, fmt.Errorf("create token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute token request: %w", err)
	}
	defer resp.Body.Close()

	var result struct {
		AccessToken  string `json:"access_token"`
		TokenType    string `json:"token_type"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		Error        string `json:"error"`
		ErrorDesc    string `json:"error_description"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, fmt.Errorf("decode token response: %w", err)
	}
	if result.Error != "" {
		return nil, fmt.Errorf("gitlab token error: %s - %s", result.Error, result.ErrorDesc)
	}

	return &TokenResponse{
		AccessToken:  result.AccessToken,
		TokenType:    result.TokenType,
		RefreshToken: result.RefreshToken,
		ExpiresIn:    result.ExpiresIn,
	}, nil
}

func (p *GitLabProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, gitlabUserInfoURL, nil)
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

	var userData map[string]interface{}
	if err := json.NewDecoder(resp.Body).Decode(&userData); err != nil {
		return nil, fmt.Errorf("decode user info response: %w", err)
	}

	userID := ParseSocialID(userData["id"])
	name, _ := userData["name"].(string)
	if name == "" {
		name, _ = userData["username"].(string)
	}
	email, _ := userData["email"].(string)
	avatar, _ := userData["avatar_url"].(string)

	return &UserInfo{
		ProviderUserID: userID,
		Email:          email,
		Name:           name,
		AvatarURL:      avatar,
		RawData:        userData,
	}, nil
}
