package handler

import (
	"errors"
	"net/http"
	"strconv"

	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
)

// PayGateHandler 承载 SSO 用户中心「付款与订单」代理接口。
// 所有接口均位于 /api/user/* 认证组下，buyer_sub 强制取自会话 user.ID，绝不信任客户端传参。
type PayGateHandler struct {
	paygateService *service.PayGateService
}

// NewPayGateHandler 创建用户订单代理处理器。
func NewPayGateHandler(paygateService *service.PayGateService) *PayGateHandler {
	return &PayGateHandler{paygateService: paygateService}
}

func writePayGateError(w http.ResponseWriter, err error) {
	var pgErr *service.PayGateError
	if errors.As(err, &pgErr) {
		writeJSON(w, pgErr.Status, map[string]string{
			"code":  pgErr.Code,
			"error": pgErr.Message,
		})
		return
	}
	writeJSON(w, http.StatusInternalServerError, map[string]string{
		"code":  "INTERNAL_ERROR",
		"error": "查询支付订单失败，请稍后重试",
	})
}

// GetOrderServiceStatus 处理 GET /api/user/orders/status。
// 供用户中心判断是否展示「付款与订单」入口，不暴露网关地址或密钥。
func (h *PayGateHandler) GetOrderServiceStatus(w http.ResponseWriter, r *http.Request) {
	if middleware.UserFromContext(r.Context()) == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}
	writeJSON(w, http.StatusOK, h.paygateService.Status())
}

// ListOrders 处理 GET /api/user/orders?page=&page_size=&status=&app_id=。
func (h *PayGateHandler) ListOrders(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	qp := r.URL.Query()
	page := 1
	if rawPage := qp.Get("page"); rawPage != "" {
		v, err := strconv.Atoi(rawPage)
		if err != nil || v < 1 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"code": "VALIDATION", "error": "page 参数必须为正整数"})
			return
		}
		page = v
	}
	pageSize := 20
	if rawSize := qp.Get("page_size"); rawSize != "" {
		v, err := strconv.Atoi(rawSize)
		if err != nil || v < 1 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"code": "VALIDATION", "error": "page_size 参数必须为正整数"})
			return
		}
		pageSize = v
	}

	resp, err := h.paygateService.ListUserOrders(r.Context(), user.ID, service.UserOrderQuery{
		Page:     page,
		PageSize: pageSize,
		Status:   qp.Get("status"),
		AppID:    qp.Get("app_id"),
	})
	if err != nil {
		writePayGateError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// GetOrderDetail 处理 GET /api/user/orders/{orderNo}。
func (h *PayGateHandler) GetOrderDetail(w http.ResponseWriter, r *http.Request) {
	user := middleware.UserFromContext(r.Context())
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权或会话已过期"})
		return
	}

	orderNo := chi.URLParam(r, "orderNo")
	resp, err := h.paygateService.GetUserOrder(r.Context(), user.ID, orderNo)
	if err != nil {
		writePayGateError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}
