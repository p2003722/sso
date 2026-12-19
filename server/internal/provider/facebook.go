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
	facebookAuthURL     = "https://www.facebook.com/v18.0/dialog/oauth"
	facebookTokenURL    = "https://graph.facebook.com/v18.0/oauth/access_token"
	facebookUserInfoURL = "https://graph.facebook.com/me"
)

type FacebookProvider struct {
	clientID     string
	clientSecret string
}

func NewFacebookProvider(clientID, clientSecret string) *FacebookProvider {
	return &FacebookProvider{
		clientID:     clientID,
		clientSecret: clientSecret,
	}
}

func (p *FacebookProvider) Name() string { return "facebook" }

func (p *FacebookProvider) GetAuthURL(state, redirectURI string) string {
	params := url.Values{
		"client_id":    {p.clientID},
		"redirect_uri": {redirectURI},
		"scope":        {"email public_profile"},
		"state":        {state},
	}
	return facebookAuthURL + "?" + params.Encode()
}

func (p *FacebookProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	data := url.Values{
		"client_id":     {p.clientID},
		"client_secret": {p.clientSecret},
		"code":          {code},
		"redirect_uri":  {redirectURI},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, facebookTokenURL, strings.NewReader(data.Encode()))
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
		AccessToken string `json:"access_token"`
		TokenType   string `json:"token_type"`
		ExpiresIn   int    `json:"expires_in"`
		Error       *struct {
			Message string `json:"message"`
			Type    string `json:"type"`
			Code    int    `json:"code"`
		} `json:"error"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, fmt.Errorf("decode token response: %w", err)
	}
	if result.Error != nil {
		return nil, fmt.Errorf("facebook token error: %s (code %d)", result.Error.Message, result.Error.Code)
	}

	return &TokenResponse{
		AccessToken: result.AccessToken,
		TokenType:   result.TokenType,
		ExpiresIn:   result.ExpiresIn,
	}, nil
}

func (p *FacebookProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	params := url.Values{
		"fields":       {"id,name,email,picture.type(large)"},
		"access_token": {token.AccessToken},
	}
	u := facebookUserInfoURL + "?" + params.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, fmt.Errorf("create user info request: %w", err)
	}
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

	userID, _ := userData["id"].(string)
	name, _ := userData["name"].(string)
	email, _ := userData["email"].(string)

	avatarURL := ""
	if picture, ok := userData["picture"].(map[string]interface{}); ok {
		if data, ok := picture["data"].(map[string]interface{}); ok {
			avatarURL, _ = data["url"].(string)
		}
	}

	return &UserInfo{
		ProviderUserID: userID,
		Email:          email,
		Name:           name,
		AvatarURL:      avatarURL,
		RawData:        userData,
	}, nil
}
