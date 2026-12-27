package netutil

import (
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestIsBenchmarkFakeIP(t *testing.T) {
	cases := []struct {
		ip   string
		want bool
	}{
		{"198.17.255.255", false},
		{"198.18.0.1", true},
		{"198.18.1.128", true},
		{"198.19.255.254", true},
		{"198.20.0.1", false},
		{"116.128.170.42", false},
		{"127.0.0.1", false},
		{"::1", false},
	}
	for _, tc := range cases {
		got := IsBenchmarkFakeIP(net.ParseIP(tc.ip))
		if got != tc.want {
			t.Fatalf("IsBenchmarkFakeIP(%s) = %v，期望 %v", tc.ip, got, tc.want)
		}
	}
}

func TestNewResilientHTTPClient_LoopbackOK(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	client := NewResilientHTTPClient(5 * time.Second)
	resp, err := client.Get(srv.URL)
	if err != nil {
		t.Fatalf("本地回环请求失败: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("期望状态码 200，实际为 %d", resp.StatusCode)
	}
}
