package provider

import (
	"errors"
	"net/url"
	"regexp"
	"strings"
)

var sensitiveQueryParamPattern = regexp.MustCompile(`(?i)([?&](?:secret|client_secret|access_token|refresh_token|id_token|code)=)[^&\s"'<>]+`)

// redactErr 移除错误文本或 *url.Error 中可能包含的敏感凭据参数（如 secret、access_token）。
func redactErr(err error) error {
	if err == nil {
		return nil
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		safeURL := redactURLString(urlErr.URL)
		inner := ""
		if urlErr.Err != nil {
			inner = sensitiveQueryParamPattern.ReplaceAllString(urlErr.Err.Error(), "${1}***")
		}
		return errors.New(strings.TrimSpace(urlErr.Op + " " + safeURL + ": " + inner))
	}
	return errors.New(sensitiveQueryParamPattern.ReplaceAllString(err.Error(), "${1}***"))
}

func redactURLString(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return sensitiveQueryParamPattern.ReplaceAllString(raw, "${1}***")
	}
	q := u.Query()
	for k := range q {
		switch strings.ToLower(k) {
		case "secret", "client_secret", "access_token", "refresh_token", "id_token", "code":
			q.Set(k, "***")
		}
	}
	u.RawQuery = q.Encode()
	return u.String()
}
