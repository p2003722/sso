package service

import (
	"fmt"
	"net"
	"strings"
	"sync"

	"github.com/lionsoul2014/ip2region/binding/golang/xdb"
)

// IPService 提供基于 ip2region .xdb 文件的 IP 归属地解析，缓存 VectorIndex 并支持原子热重载。
type IPService struct {
	mu      sync.RWMutex
	v4Path  string
	v6Path  string
	v4Index []byte
	v6Index []byte
}

func NewIPService(v4Path, v6Path string) *IPService {
	s := &IPService{
		v4Path: v4Path,
		v6Path: v6Path,
	}
	s.Reload()
	return s
}

// Reload 在原子替换 .xdb 文件后刷新 VectorIndex 缓存，避免每次查询重读索引头。
func (s *IPService) Reload() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.v4Path != "" {
		if idx, err := xdb.LoadVectorIndexFromFile(s.v4Path); err == nil {
			s.v4Index = idx
		}
	}
	if s.v6Path != "" {
		if idx, err := xdb.LoadVectorIndexFromFile(s.v6Path); err == nil {
			s.v6Index = idx
		}
	}
}

// Lookup resolves an IP address string to a clean regional location name.
func (s *IPService) Lookup(ipStr string) string {
	ipStr = strings.TrimSpace(ipStr)
	ipStr = strings.Trim(ipStr, "[]")
	if ipStr == "" || ipStr == "::1" || ipStr == "127.0.0.1" || strings.HasPrefix(ipStr, "localhost") {
		return "本地内网"
	}

	ip := net.ParseIP(ipStr)
	if ip == nil {
		return "未知"
	}

	s.mu.RLock()
	v4Path, v4Idx := s.v4Path, s.v4Index
	v6Path, v6Idx := s.v6Path, s.v6Index
	s.mu.RUnlock()

	var searcher *xdb.Searcher
	var err error

	if ip.To4() != nil {
		if v4Idx != nil {
			searcher, err = xdb.NewWithVectorIndex(xdb.IPv4, v4Path, v4Idx)
		} else {
			searcher, err = xdb.NewWithFileOnly(xdb.IPv4, v4Path)
		}
	} else {
		if v6Idx != nil {
			searcher, err = xdb.NewWithVectorIndex(xdb.IPv6, v6Path, v6Idx)
		} else {
			searcher, err = xdb.NewWithFileOnly(xdb.IPv6, v6Path)
		}
	}

	if err != nil {
		fmt.Printf("IP Lookup failed to load searcher: %v\n", err)
		return "未知"
	}
	defer searcher.Close()

	region, err := searcher.Search(ipStr)
	if err != nil {
		fmt.Printf("IP Lookup search failed for %s: %v\n", ipStr, err)
		return "未知"
	}

	return parseRegionString(region)
}

func parseRegionString(region string) string {
	if region == "" {
		return "未知"
	}

	parts := strings.Split(region, "|")
	if len(parts) < 6 {
		return region
	}

	country := parts[1]
	province := parts[2]
	city := parts[3]
	district := parts[4]
	isp := parts[5]

	if country == "0" || country == "" {
		return "未知"
	}

	var res []string
	res = append(res, country)

	if province != "0" && province != "" {
		res = append(res, province)
	}
	if city != "0" && city != "" {
		res = append(res, city)
	}
	if district != "0" && district != "" {
		res = append(res, district)
	}
	if isp != "0" && isp != "" {
		res = append(res, isp)
	}

	return strings.Join(res, " ")
}
