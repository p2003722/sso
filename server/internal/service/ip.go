package service

import (
	"fmt"
	"net"
	"strings"

	"github.com/lionsoul2014/ip2region/binding/golang/xdb"
)

type IPService struct {
	v4Path string
	v6Path string
}

func NewIPService(v4Path, v6Path string) *IPService {
	return &IPService{
		v4Path: v4Path,
		v6Path: v6Path,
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

	var searcher *xdb.Searcher
	var err error

	if ip.To4() != nil {
		searcher, err = xdb.NewWithFileOnly(xdb.IPv4, s.v4Path)
	} else {
		searcher, err = xdb.NewWithFileOnly(xdb.IPv6, s.v6Path)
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
