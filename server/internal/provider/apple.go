package provider

import (
	"context"
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	appleAuthURL  = "https://appleid.apple.com/auth/authorize"
	appleTokenURL = "https://appleid.apple.com/auth/token"
)

// AppleProvider implements OAuth for Apple Sign In.
type AppleProvider struct {
	clientID       string
	teamID         string
	keyID          string
	privateKeyPath string
	privateKeyPEM  string
}

// NewAppleProvider creates a new Apple OAuth provider.
func NewAppleProvider(clientID, teamID, keyID, privateKeyPath, privateKeyPEM string) *AppleProvider {
	return &AppleProvider{
		clientID:       clientID,
		teamID:         teamID,
		keyID:          keyID,
		privateKeyPath: privateKeyPath,
		privateKeyPEM:  privateKeyPEM,
	}
}

func (p *AppleProvider) Name() string { return "apple" }

func (p *AppleProvider) GetAuthURL(state, redirectURI string) string {
	params := url.Values{
		"client_id":     {p.clientID},
		"redirect_uri":  {redirectURI},
		"response_type": {"code id_token"},
		"scope":         {"name email"},
		"state":         {state},
		"response_mode": {"form_post"},
	}
	return appleAuthURL + "?" + params.Encode()
}

func (p *AppleProvider) ExchangeCode(ctx context.Context, code, redirectURI string) (*TokenResponse, error) {
	clientSecret, err := p.generateClientSecret()
	if err != nil {
		return nil, fmt.Errorf("generate client secret: %w", err)
	}

	data := url.Values{
		"client_id":     {p.clientID},
		"client_secret": {clientSecret},
		"code":          {code},
		"redirect_uri":  {redirectURI},
		"grant_type":    {"authorization_code"},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, appleTokenURL, strings.NewReader(data.Encode()))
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
		IDToken      string `json:"id_token"`
		Error        string `json:"error"`
		ErrorDesc    string `json:"error_description"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("decode token response: %w", err)
	}
	if result.Error != "" {
		return nil, fmt.Errorf("apple token error: %s - %s", result.Error, result.ErrorDesc)
	}

	return &TokenResponse{
		AccessToken:  result.AccessToken,
		TokenType:    result.TokenType,
		RefreshToken: result.RefreshToken,
		ExpiresIn:    result.ExpiresIn,
		IDToken:      result.IDToken,
	}, nil
}

func (p *AppleProvider) GetUserInfo(ctx context.Context, token *TokenResponse) (*UserInfo, error) {
	// Apple provides user info via the id_token JWT
	if token.IDToken == "" {
		return nil, fmt.Errorf("no id_token in Apple response")
	}

	// Parse the id_token without verification (Apple's public keys would be needed for full verification)
	parser := jwt.NewParser(jwt.WithoutClaimsValidation())
	claims := jwt.MapClaims{}
	_, _, err := parser.ParseUnverified(token.IDToken, claims)
	if err != nil {
		return nil, fmt.Errorf("parse id_token: %w", err)
	}

	sub, _ := claims["sub"].(string)
	email, _ := claims["email"].(string)

	// Apple may use private email relay; the email is still valid
	return &UserInfo{
		ProviderUserID: sub,
		Email:          email,
		Name:           "", // Apple only provides name on first authorization
		RawData: map[string]interface{}{
			"sub":            sub,
			"email":          email,
			"email_verified": claims["email_verified"],
			"is_private_email": claims["is_private_email"],
		},
	}, nil
}

// generateClientSecret creates the ES256-signed JWT client secret required by Apple.
func (p *AppleProvider) generateClientSecret() (string, error) {
	var keyData []byte
	var err error
	if p.privateKeyPEM != "" {
		keyData = []byte(p.privateKeyPEM)
	} else if p.privateKeyPath != "" {
		keyData, err = os.ReadFile(p.privateKeyPath)
		if err != nil {
			return "", fmt.Errorf("read private key file: %w", err)
		}
	} else {
		return "", fmt.Errorf("no apple private key configured (path or PEM)")
	}

	block, _ := pem.Decode(keyData)
	if block == nil {
		return "", fmt.Errorf("failed to decode PEM block")
	}

	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return "", fmt.Errorf("parse private key: %w", err)
	}

	ecKey, ok := key.(*ecdsa.PrivateKey)
	if !ok {
		return "", fmt.Errorf("private key is not ECDSA")
	}

	now := time.Now()
	claims := jwt.MapClaims{
		"iss": p.teamID,
		"iat": now.Unix(),
		"exp": now.Add(5 * time.Minute).Unix(),
		"aud": "https://appleid.apple.com",
		"sub": p.clientID,
	}

	jwtToken := jwt.NewWithClaims(jwt.SigningMethodES256, claims)
	jwtToken.Header["kid"] = p.keyID

	signedToken, err := jwtToken.SignedString(ecKey)
	if err != nil {
		return "", fmt.Errorf("sign client secret: %w", err)
	}

	return signedToken, nil
}
