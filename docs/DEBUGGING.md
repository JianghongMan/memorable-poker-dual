# 开发与排错

## 文件入口

| 文件 | 负责内容 |
| --- | --- |
| `server.mjs` | Node HTTP 入口、静态文件、房间 API、请求解析及错误响应 |
| `src/rooms.mjs` | 座位凭证、阶段切换、服务器截止时间、确认顺序、按玩家过滤状态 |
| `src/poker.mjs` | 发牌、牌力计算、合法王声明、全场最强搜索及计分 |
| `public/app.js` | 房间操作、状态轮询、本地选牌和倒计时显示 |
| `public/styles.css` | 牌桌、房间设置、移动端布局 |
| `test/game.test.mjs` | 固定牌局、可控服务器时钟、计分及 HTTP 测试 |

## 常用检查

1. **邀请链接打不开。** 确认两台设备访问的是同一个服务地址。检查链接里的主机和端口，从朋友的设备打开该地址首页。局域网内使用房主的局域网地址。
2. **地址栏已有房间号，但仍停在首页。** 地址里出现 `?room=...` 说明客户端收到了房间号。先在同一个窗口刷新。如果一直停在首页，确认运行的是 GitHub 最新版本，再检查开发者工具 Console 中的页面错误。
3. **两个窗口显示同一个座位。** 普通标签页共享浏览器存储。第二位玩家应使用无痕窗口、单独的浏览器配置或另一台设备。刷新原页面可恢复座位，但清除该站点存储会丢失座位凭证。
4. **「开始游戏」没有亮起。** 确认另一位玩家已通过邀请加入，且两人都勾选了「参加本局」。如果「保存设置」亮起，房主应先保存修改，再由两人重新勾选。也可以把设置改回已保存的值，继续使用原有的准备状态。「开始游戏」下方会提示当前原因。
5. **倒计时或确认先后有争议。** 打开浏览器开发者工具的 Network 面板，检查 `GET /api/rooms/:id` 里的 `phase`、`serverTime` 和 `deadline`。显示时间会估算传输延迟，真正截止时间以服务器为准。揭晓后的 `result.players[].submission.order` 记录有效确认的先后。
6. **王无效或同牌型得分不同。** 揭晓后核对九张记忆牌及三张公共牌，检查是否重复声明了桌面已有的标准牌。用 `result.best.rank` 与 `result.players[].submission.rank` 对照牌型及踢脚牌，再看 `handPoints` 和 `speedPoints`。
7. **重启后房间消失。** 房间只在单个服务进程的内存中保存，连续 12 小时没有玩家活动也会过期。重新创建房间即可恢复游戏。

反馈 bug 时，记录发生的阶段、当前轮数、房间设置、玩家座位、操作顺序、期望和实际得分。可附揭晓后截图、HTTP 状态码或错误代码。请从分享的请求里删除 `Authorization` 请求头，因为它含有座位凭证。

## 接口和状态

客户端同源请求使用 `Authorization: Bearer <token>`。邀请链接只含房间 ID，座位凭证留在对应浏览器。创建和加入在同一凭证下可重试。

| 方法和路径 | 用途与请求体 |
| --- | --- |
| `POST /api/rooms` | 创建房间 |
| `POST /api/rooms/:id/join` | 加入空座或恢复既有座位 |
| `GET /api/rooms/:id` | 获取指定座位可见的状态 |
| `POST /api/rooms/:id/name` | 开局前设置自己的 `{ name }`。空字符串恢复默认座位名。 |
| `POST /api/rooms/:id/ready` | `{ ready }` |
| `POST /api/rooms/:id/settings` | 房主更新 `{ memorySeconds, pickSeconds, rounds, jokers }` |
| `POST /api/rooms/:id/start` | 房主开局 |
| `POST /api/rooms/:id/confirm` | `{ roundKey, picks, declaration }`，位置索引为 0–8 |
| `POST /api/rooms/:id/next` | 房主以 `{ roundKey }` 开始下一轮 |
| `POST /api/rooms/:id/rematch` | 房主在任一回合结算后以 `{ roundKey }` 回到准备阶段。保留座位、房间链接和设置，清空分数及准备状态。 |

主流程是 `lobby → memory → pick → reveal`。最终回合直接进入 `finished`。服务端在每次授权请求前推进阶段，两个截止时间均从本轮开始计算，即使玩家断开也继续流逝。客户端约每 400 毫秒轮询。回合使用唯一的 `roundKey`，旧请求无法提交到新回合。选牌时，双方的 `players[].confirmed` 都会同步。响应只把自己的所选位置发给自己，扣牌牌面、对方所选位置及王声明等到揭晓时公开。浏览器曾在记忆阶段收到牌面，游戏依赖玩家遵守记忆玩法。

最终结算的 `matchStats` 按座位返回整局统计。揭晓后的 `submission.elapsedMs` 是从选牌阶段开始到有效确认的毫秒数，`submission.order` 表示同一轮的确认先后。首次确认次数直接从提交顺序累计，速度分来自每轮结算。未有效确认的轮次只计弃权。重开时清零整局统计。

服务端错误返回 `{ code, message }`。常见代码包括 `ROOM_MISSING`、`ROOM_FULL`、`NOT_READY`、`ROUND`、`PHASE`、`JOKER_REQUIRED` 和 `JOKER_INVALID`。服务器只记录意外错误，规则拒绝可直接从网络响应查到。

## 单独运行测试

```bash
npm test
node --test --test-name-pattern="Joker" test/game.test.mjs
```

测试用固定牌面和可控时钟复现稀有组合、截止点和不同提交顺序，无需等待真实倒计时。
