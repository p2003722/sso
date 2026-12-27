package provider

import (
	"time"

	"sso-server/internal/netutil"
)

// oauthHTTPClient 供全部第三方 OAuth 渠道共用，带请求超时与 Fake-IP 死锁自动回退能力。
var oauthHTTPClient = netutil.NewResilientHTTPClient(12 * time.Second)
