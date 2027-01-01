-- 000026_add_user_groups.up.sql
-- 为用户增加 OIDC 用户组（groups）列，用于向 Proxmox VE / Grafana / Portainer 等下游应用传递组权限声明

ALTER TABLE users ADD COLUMN groups TEXT NOT NULL DEFAULT '';
