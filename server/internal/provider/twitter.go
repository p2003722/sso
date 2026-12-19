package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
)

const (
	twitterAuthURL     = "https://x.com/i/oauth2/authorize"
	twitterTokenURL    = "https://api.twitter.com/2/oauth2/token"
	twitterUserInfoURL = "https://api.twitter.com/2/users/me"
)

type TwitterProvider struct {
	clientID     string
	clientSecret string
}

func NewTwitterProvider(clientID, clientSecret string) *TwitterProvider {
	return &TwitterProvider{
		clientID:     clientID,
		clientSecret: clientSecret,
	}
}

func (p *TwitterProvider) Name() string { return "twitter" }

func (p *TwitterProvider) GetAuthURL(state, redirectURI string) string {
	var verifier string
	if parts := strings.Split(state, ":"); len(parts) >= 3 {
		verifier = parts[2]
	}
	if verifier == "" {
		// Fallback if verifier wasn't passed in state
		verifier = GeneratePKCEVerifier()
	}

	challenge := GeneratePKCEChallenge(verifier)

	params := url.Values{
		"response_type":         {"code"},
		"client_id":             {p.clientID},
		"redirect_uri":          {redirectURI},
		"scope":                 {"users.read tweet.read"},
		"state":                 {state},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
	}
	return twitterAuthURL + "?" + params.Encode()
}

func (p *TwitterProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	verifier, _ := ctx.Value("code_verifier").(string)

	data := url.Values{
		"code":          {code},
		"grant_type":    {"authorization_code"},
		"redirect_uri":  {redirectURI},
		"code_verifier": {verifier},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, twitterTokenURL, strings.NewReader(data.Encode()))
	if err != nil {
		return nil, fmt.Errorf("create token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	req.SetBasicAuth(p.clientID, p.clientSecret)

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
		return nil, fmt.Errorf("twitter token error: %s - %s", result.Error, result.ErrorDesc)
	}

	return &TokenResponse{
		AccessToken:  result.AccessToken,
		TokenType:    result.TokenType,
		RefreshToken: result.RefreshToken,
		ExpiresIn:    result.ExpiresIn,
	}, nil
}

func (p *TwitterProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	// Request name, username, profile_image_url
	params := url.Values{
		"user.fields": {"profile_image_url"},
	}
	u := twitterUserInfoURL + "?" + params.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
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

	// Read body for debugging
	bodyBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read user info response body: %w", err)
	}
	log.Printf("[TWITTER] GetUserInfo status: %d, body: %s", resp.StatusCode, string(bodyBytes))

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("twitter user info API returned status %d: %s", resp.StatusCode, string(bodyBytes))
	}

	var result struct {
		Data struct {
			ID              string `json:"id"`
			Name            string `json:"name"`
			Username        string `json:"username"`
			ProfileImageURL string `json:"profile_image_url"`
		} `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}

	if err := json.Unmarshal(bodyBytes, &result); err != nil {
		return nil, fmt.Errorf("decode user info response: %w", err)
	}

	if len(result.Errors) > 0 {
		return nil, fmt.Errorf("twitter user info error: %s", result.Errors[0].Message)
	}

	userID := result.Data.ID
	name := result.Data.Name
	if name == "" {
		name = result.Data.Username
	}
	avatarURL := result.Data.ProfileImageURL

	// Email is typically not available on Twitter API v2 unless requested via OIDC ID token,
	// let's try to extract email from raw JSON if present, otherwise fallback to empty.
	return &UserInfo{
		ProviderUserID: userID,
		Email:          "", // Email scope in v2 is restricted, default to empty
		Name:           name,
		AvatarURL:      avatarURL,
		RawData: map[string]interface{}{
			"id":                result.Data.ID,
			"name":              result.Data.Name,
			"username":          result.Data.Username,
			"profile_image_url": result.Data.ProfileImageURL,
		},
	}, nil
}
