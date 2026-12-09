# 标签打印器共享存储

线上服务运行在 113.46.146.119，HTTPS 入口为 `https://laozitaoism.cn/label-storage/v1/`。Nginx 转发到本机 17846 端口。使用 `systemctl status label-printer` 查看状态，使用 `journalctl -u label-printer` 查看日志。SQLite 数据库位于 `/var/lib/label-printer/labels.sqlite3`，在线备份可使用 SQLite 的 `.backup` 命令。

客户端请求携带 `Authorization: Bearer <共享凭据>`。服务端从 `/etc/label-printer.env` 读取 `LABEL_TOKEN`。打包时项目根目录需要有 `cloud-access.json`，其中的 `url` 为上面的 HTTPS 地址（含结尾斜杠），`token` 为相同凭据。该文件已排除在 Git 之外。普通使用者直接双击集团分发的程序。

## 读写

按键读取使用 `GET /get?key=label%2F标签编号`，返回 `value`、`version` 和 `deleted`。无记录时返回 404。

按键写入使用 `POST /set`，请求正文为 JSON 对象，包含 `key` 和 `value`。更新时把上次读取的 `version` 一并传入。标签的键使用 `label/<id>`，值中的 `id` 与键一致。重试同一笔写入时可复用同一 UUID 作为 `id`。版本冲突时服务返回 409，并将提交的内容保留在修改记录中。

客户端通过 `GET /get?after=<序号>` 分页读取版本，通过 `POST /set` 成批提交离线操作。删除和恢复都产生新版本。数据包含标签、每个标签的打印设置、上次生产日期和输入记忆。

## 本机数据

Windows 的工作副本、版本内容和待上传队列保存在 `%APPDATA%\label-printer\shared-data`。其中的 `标签软件数据.json` 可单独导入。需要完整保留离线队列和历史时，关闭程序后复制整个目录。界面的「本机备份」可打开此位置。

启动时优先读取程序旁的旧版 `标签软件数据.json`，否则读取旧版用户配置。手动「导入」同样执行合并。相同标签的不同内容保留为历史版本。两台电脑编辑同一版本时，最先提交的修改成为当前内容，另一份可以在「修改记录」中查看和恢复。

在项目根目录运行 `node scripts/test-shared-store.js` 可用临时 SQLite 数据库验证旧数据迁移、离线重启、冲突和恢复。需要本机有 Node.js、Python 3 及项目依赖。
