# SSO 实战接入 Cookbook（食谱）

> 不同于只罗列接口字段的 API 参考文档，**Cookbook** 是按“真实下游应用与高频业务场景”编写的手把手配置配方：告诉你第一步填什么 URL、第二步勾什么开关、第三步贴哪段代码即可直接跑通。

## 食谱目录

1. [Proxmox VE 接入 OIDC 与用户组权限映射](./01-proxmox-ve.md)
2. [主流自托管矩阵一键接入（Grafana / Portainer / Home Assistant / OpenList）](./02-selfhosted-matrix.md)
3. [泛域名回调与微信服务号授权域名中继实战](./03-wildcard-and-wechat-relay.md)
4. [AI Agent 与 MCP 设备流（RFC 8628）及人机协同委托授权](./04-ai-agent-and-mcp.md)

## 配套最小可运行示例

- [examples/oidc-quickstart](../../examples/oidc-quickstart/README.md)：零外部依赖 Go 标准库演示 OAuth 2.0 + PKCE `S256` 登录、换票、解析 `groups` 与单点登出。
