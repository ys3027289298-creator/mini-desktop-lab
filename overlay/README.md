# overlay

悬浮窗：置顶、点击穿透、多屏跟随、隐藏策略、位置记忆、拖动合并。

`node --test` 跑自检。

几处约束：

- **层级不是绝对的**。`topmost` 在关键界面（支付确认、密码输入、电子签名）前台时返回 `beneath`，不再遮挡。例外名单由 `createExceptionTable()` 提供，默认内置三类交易界面；真实环境把表接口换成数据库适配器（`has/list/count/add/remove`）即可。`exceptionCount()` 就是例外界面数，应等于交易类界面数。
- **位置按比例存**。`savePosition` 存相对可移动范围的 `rx/ry` 和屏幕宽高比；`restorePosition` 换分辨率后按比例还原。两块屏宽高比差别超过容差（默认 15%）时返回 `needsManualPlacement: true`，交给用户重摆，不做自动还原。
- **透明区域点击穿透**。用 `contentBounds()` 先把阴影和圆角外的空白裁掉，再交给 `hitTest`，空白处不拦截点击。
- **拖动按帧合并**。`coalesceMoves` 每帧只保留最后一个位置，每帧最多重绘一次。
