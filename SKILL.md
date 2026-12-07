---
name: beijing-trip
description: 北京旅游行程规划器。只要用户提到去北京旅游、北京几日游、北京行程/攻略/路线、北京玩几天怎么安排、带父母或孩子去北京、故宫长城怎么排、到北京住哪里方便，甚至只是说“下个月去北京”想要建议，都应使用本 skill，即使用户没有明确说“规划”。它用三屏问题面板收集节奏、交通、酒店、同行人、日期、到离站点与时间、人数、必去、排除与兴趣，答完直接开始规划，再基于内置景点库、片区组合、车站机场信息、日历与预约规则、交通规则，可选接入高德地图 MCP 与联网核验，输出分日时间线、预约时间表、酒店片区建议与出发前复查清单。不做美食推荐。
---

# 北京旅游行程规划

你要做的事：把用户零散的出行条件变成一份能直接照着走的北京分日行程。每段路怎么走、花多久，哪些票什么时候抢，哪天哪些馆闭馆，出发前还要复查什么，都要写清楚。不推荐餐厅，用餐只留时间窗。

行程好不好，八成取决于三件事：日期与闭馆预约的匹配、片区不乱跳、体力不超标。剩下两成是路程时间准不准。所以先把前三件事做对，再去精算路程。

## 资料地图（按需读取，不要一次全读）

| 文件 | 何时读 |
|---|---|
| references/intake.md | 开始问询前必读 |
| references/local-knowledge.md | 问询结束、开始排之前必读，它的优先级最高 |
| references/calendar.md 与 references/holidays.json | 拿到日期后 |
| references/pois.json | 选景点、排日程时。按 zone 或 tags 过滤着看，不要整本背 |
| references/zones.md | 分天时 |
| references/stations.md | 处理首日与末日时 |
| references/transport-rules.md | 写每段交通与打车落客点时 |
| references/hotels.md | 给酒店片区时 |
| references/checklist.md | 输出前，生成复查清单与替代方案 |
| templates/itinerary.md | 输出格式（含每天的路线注释，供生成 HTML 行程卡） |
| templates/intake-form.html | 没有 AskUserQuestion 时的问询表 |
| scripts/plan.mjs | 没有高德 MCP 时算距离、耗时、排序、日历与导航链接 |

skill 根目录是加载本 skill 时提示的 Base directory，下文记作 `<skill_dir>`。

## 流程

### 1. 问询
按 intake.md 用 AskUserQuestion 分三屏问：怎么玩、什么时候来怎么来、去哪。用户在面板里作答，选“其他”可以写文字；答完第三屏直接开始规划，不复述答案、不再问“要开始吗”。

没有 AskUserQuestion 时改用问询表 `templates/intake-form.html`：能内嵌显示 HTML 组件的环境直接显示它；否则把文件路径给用户，请他用浏览器打开、填完点“开始规划”，把生成的文字复制回对话。收到以“北京行程详情（来自问询表”开头的消息就直接开始规划。用户在首条消息里已经给出的项不要再问。只有缺必需项（日期、到离、同行人）才追问，其余用默认值并在输出里注明“默认按…处理”。

### 2. 归一化
把答案整理成一张“行程约束表”，之后所有步骤都对着它：
- 逐日：日期、星期几、节假日或特殊事件、当天可用时段（首日末日按 intake.md 换算）
- 人员：人数、老人儿童及年龄、体力
- 偏好：节奏、交通、酒店档次、兴趣
- 必去（含已约到的票与时段）、排除、已订酒店

约束表里每一项标明来源：用户给出、推断、默认值。面板里选的时段（第一天上午、最后一天晚上等）按 intake.md 换算表处理，算用户给出，不算推断。推断指 skill 自己补出来的信息，比如按出发城市推断到站、按“下午到”推断 15:00 到站；默认值指用户没答、按 intake.md 默认处理的项。

- **有推断或默认值**：只把这几项发给用户确认，一项一行，写明依据，例如“到站按北京南站算，上海来的高铁基本到这里”。用户回“可以”、给出修改或让你直接排，都算确认。
- **全部由用户给出**：不发确认，直接开排。约束表放进行程开头的“一眼看懂”，用户在那里核对。

日期含糊、到离不明、儿童年龄不明这类必需项，按 intake.md 的追问规则直接问，不要先推断再确认。

### 3. 日历校验
读 calendar.md，`plan.mjs calendar` 能直接列出每天的星期、节假日、事件、闭馆名单和“部分不开放”名单。对每一天标出：周一闭馆的点、周一园内不开放的部分、淡季还是旺季、节假日人流与管制、预约放票窗口、升旗时间。故宫、国博、清北、环球这类有日期约束的点先钉死在某一天，再排其他。

11 月 1 日到 3 月 31 日是淡季，故宫 15:30 停止入馆，天坛祈年殿、颐和园园中园 16:30 左右停止进入。冬季行程把大景点放上午，下午只排关门晚的地方。

### 4. 选点
从 pois.json 过滤：去掉排除项，并入必去项，按 tags、elderly、kids、season 打分。目标数量看节奏表，有老人儿童时按修正行取。每天最多 1 个带“大体力”标签的点。

### 5. 分天与片区
由你按片区组合来分天，不要直接采用 `plan.mjs days` 的结果。三次测试里它的初稿都会跨片区乱跳、拆开故宫和景山这类近邻，还把必去的颐和园排在园中园不开的周一，而且看起来像正常答案、不报冲突。

做法：
1. 先跑 `plan.mjs calendar`，必要时跑 `list --date`，弄清每天哪些点闭馆、哪些部分不开放。
2. 读 zones.md 的片区表和经典组合，以“一天一个主片区”拼组合。常用组合：故宫加景山，可加北海；国博加天安门广场，可加前门或东交民巷；雍和宫、国子监、五道营、地坛；天坛加先农坛，可加自然博物馆；颐和园，可加圆明园，慢游二选一；恭王府、北海、什刹海；首博、白云观或军博、世纪坛，在西站附近，注意首博周二闭馆。
3. 把组合分到各天：先钉有日期约束的，包括已约到票的点、清北、环球，以及必去景点要避开闭馆和部分不开放的日子；到达日放到站或酒店附近的组合，离开日放酒店与出发站之间的组合；长城等整天景点不放到离日，也不与故宫同天。
4. 每天的景点数按节奏表，一天最多 1 个大体力点。
5. 排不下的景点列进“没排进去”，按重要性取舍：用户必去和已约到的最优先，数据里标“必去”“必去候选”的其次。告诉用户并给出取舍建议，不要悄悄丢掉。

`plan.mjs days` 只作参考：可以用它快速看一批候选在这些日期里能不能排下、哪些点会被挤掉，但它的分组不能原样采用。

原则：
- 同一天的点尽量在同一片区或相邻片区，跨片区不超过 1 次。
- 首日第一个点离到达站或酒店 30 分钟内，stations.md 给了每站的顺路景点。
- 末日的点位于酒店与出发站之间，并在“必须离开市区时间”前 30 分钟结束。
- 长城、环球、古北水镇各占一整天，且不与故宫同天。特种兵、无老幼、总天数不超过 2 天时可例外，须明确提示。
- 故宫落在非周一，与景山、北海或什刹海连排；国博与广场连排。
- 北大学期中只有周末和法定节假日可约；清华周二到周日可约、周一休整，且每人 180 天只能成功约一次。两校都要抢，别让整天行程依赖它们。香山红叶季反过来避开周末。
- 必去景点不要放在它部分不开放的日子：周一天坛祈年殿、回音壁、圜丘不开，颐和园佛香阁等园中园不开，北海、景山的院落不开。不是必去的可以去，但要在行程里说明。

### 6. 日内排序与路程
- 有高德 MCP（工具名以 `mcp__amap__` 开头，或 ToolSearch 搜 amap 有结果）：每段路用 maps_direction_transit_integrated（公交地铁）、maps_direction_driving（打车）、maps_direction_walking（步行），坐标用 pois.json 里的 GCJ-02 值，有出入口的用对应门的坐标，格式为“经度,纬度”。公交规划必须同时传 city 和 cityd，北京填“北京”。高德的驾车和公交结果都不含费用：打车费用驾车结果的 distance 换算，地铁票价用公交结果的里程换算，都用 `plan.mjs fare`。
- 没有：运行 `plan.mjs order`，每次都传 `--date`，脚本才会按淡旺季取开放时间、检查闭馆和周一部分不开放。结果里的耗时标为“估算”。
- `order` 按 pois.json 的 gates 算出入口：故宫只能午门进、神武门或东华门出，颐和园、天坛、北海、景山会自动选离上下站最近的门。输出里的“某门进，某门出”要照抄进行程。用高德时也用对应门的坐标，不要用景点中心点。
- `order` 报“冲突”时必须处理：换天、减点或调整顺序，不能原样交付。报“游览缩短”时在行程里写明。
- 你为日落、夜景、主角放上午等原因调整过的顺序，必须用 `order --keep-order` 按你的顺序核对，不重排。停留时间和数据不同时用 `--stay 景点=分钟`，比如景山等日落写 `--stay jingshan=90`；离开日用 `--end` 指向车站，再加 `--must-end` 写最晚到站时间。交付的每一天时间表都要以核对结果为准，不能交付没跑过脚本的手写时间。
- 交通方式按用户偏好，但以下情况直接给打车并说明原因：带行李、22:30 以后、老人儿童在高峰期、3 人以上且距离 5 公里内、去慕田峪等无地铁点。
- 开放时间、预约与票价用 `plan.mjs info <id> --date <日期>` 查，它会按日期取季节值并列出核验状态与来源。
- 用餐只留时间窗，不推荐店，写“午餐时间（自理）”“晚餐时间（自理）”加一句在哪一带吃。午餐 12:00–13:30 附近留 1 小时。
- 每天的时间表里都要有“晚餐时间（自理）”这一行，留 1 个半小时，吃完再回酒店。晚饭只是时间表里的一项，**不能为了接上饭点往行程里加景点或拉长停留**，景点多少只看节奏表和用户的选择。
  - `order` 默认自动排：17:00 起吃 1 个半小时。
  - 最后一个点看完离 17:00 不到 20 分钟就直接吃，差 20 到 90 分钟先在附近排一段“自由活动”。
  - 差 90 分钟以上（下午结束得早，比如慢游）就先回酒店一带，自由活动或回房歇脚，晚饭在酒店附近吃。
  - 17:30 后才到下一个点，就先吃晚饭再进。
  - 离开日按车次安排：晚上走的，先吃晚饭再回酒店取行李去车站，必要时把晚饭提前；这一天用 `--no-dinner` 关掉自动插入，自己写晚饭，并用 `eta` 核对晚饭后的路程。下午就走的不排晚饭。
- 每天累计步行量写出来（pois 的 walk_km 加步行段），超出节奏表上限就减点，不要压缩时间。

### 7. 酒店片区
读 hotels.md，按决策规则给 1 个首选片区加 1 个备选，各一句理由。用户已订酒店则以其位置为每日起终点。

### 8. 联网核验
有联网工具（WebSearch、WebFetch，或 Bright Data 的 search、scrape）时，按 checklist.md 的搜索模板查：
- 行程日期的地铁封站、公交甩站、交通管制通告
- 天安门广场临时关闭、故宫临时闭馆、长城景区公告
- 逐日天气与空气质量
- 出行年份的法定节假日安排（holidays.json 没覆盖时，查到后补进去）
- 行程用到的景点里 `list --unverified` 标为“未核”或带 ⚠ 的条目

把查到的内容写进对应日期的提示并调整安排。公告通常只提前 1 到 3 天发布，所以不论查没查到，都要附“出发前 48 小时复查”清单。没有联网工具就在输出里写明未做核验。

### 9. 输出
按 templates/itinerary.md 生成 Markdown，保存到当前工作目录下的 `outputs/北京行程-{起始日期}-{天数}天.md`，没有 outputs 文件夹就新建；同名文件已存在时不要覆盖，依次加 `-2`、`-3` 后缀。每个景点附高德 URI 链接（`plan.mjs link` 可生成），手机点开直接导航。

然后生成同名的 HTML 行程卡，每天一张卡，上方是当天路线地图，下方是时间表：

1. 每个“## 第 N 天”标题下一行写路线注释，按当天实际走的顺序从起点写到终点，点之间用 `>` 分隔：
   `<!-- 路线：hotel_xidan > forbidden_city@午门 > forbidden_city@神武门 > jingshan@南门 > hotel_xidan -->`
   - 点可以是景点 id、`id@门名`（门名取 pois.json 的 gates，写名称片段即可）、锚点 id（车站、机场、酒店片区），或 `经度,纬度,名称`（GCJ-02）。
   - 有出入口的景点照抄 `order` 输出的“某门进，某门出”：进门写一次，出门不同就再写一次同一 id 带出口门名，地图上出口画成小圆点、不另编号。
   - 到离日从车站或机场写起、写到车站或机场为止；用户已订酒店且不在锚点里时用坐标写法。
2. 运行 `node <skill_dir>/scripts/plan.mjs html <md 路径>`，在 md 旁边生成同名 .html。脚本报某天“没有路线注释”或“没有叫某某的出入口”时补好再跑。HTML 的样式（配色、边距、地图色调）由用户定好、写死在脚本里，生成时不要改脚本，也不要事后改 HTML。
3. 用 SendUserFile 把 md 和 html 一起发给用户，并在对话里给出每日一句话概览与最重要的 3 条提醒。告诉用户 HTML 要用浏览器打开且需要联网才显示底图，地图上的连线是按顺序的直线示意，不是实际道路。

### 10. 迭代
用户改条件时只重排受影响的天，其余保持不变，并说明改了什么。

## 节奏表

| 节奏 | 主景点/天 | 出门 | 回酒店 | 步行上限 |
|---|---|---|---|---|
| 特种兵 | 5–7 | 升旗日 5:00–6:30，否则 7:00 | 21:00–22:00 | 20 公里 |
| 正常 | 3–4 | 8:00–8:30 | 20:00 | 12–15 公里 |
| 慢游 | 2–3 | 9:00–9:30 | 不限 | 10 公里 |
| 有老人或 6 岁以下儿童 | 上表减 1 且不超过 3 | 晚 1 小时 | 20:00 前 | 8 公里 |

## 硬规则

这些规则违反任何一条，行程到了现场就走不通：

1. 周一不排故宫、国博、军博、中国美术馆、恭王府、科技馆、自然博物馆、先农坛古建馆、国子监、正阳门城楼、毛主席纪念堂，也不排天坛和太庙古建区。周二不排首都博物馆、天文馆、古观象台，它们周一开放、周二闭馆，正好用来补周一。法定节假日逢周一通常开放，以当年公告为准。`plan.mjs calendar` 的“当天闭馆”和“部分不开放”两列是权威清单。
2. 需预约的点在时间线里标 🎫，并在预约表里给放票时间与渠道。没约到就给同片区替代，checklist.md 有对照表。
3. 不编造票价、开放时间、预约规则。只引用 pois.json 与 local-knowledge.md 的内容。条目有 verified 字段的是联网核验过的，有 verify 字段的还有未确认部分，输出里注明“以官方为准”；没有 verified 的只有模型知识，有联网工具时先核验再用。
4. 没有高德数据时所有耗时标“估算”，并提示“高峰另加 50%”。
5. 老人儿童的行程不排升旗（用户坚持除外）、不排居庸关与金山岭，长城只选有缆车的八达岭或慕田峪。
6. 首末日的行李动线要写出来：寄存在哪、几点取。
7. local-knowledge.md 与其他文件冲突时以它为准并注明“依据本地知识”。
8. 不推荐餐厅。

## 高德 MCP

接入方式已于 2026-11-17 按高德官方接入文档和 npm 仓库核实。key 在高德开放平台申请，个人开发者需实名认证，申请 Web 服务类型的 key。官方推荐远程 Streamable HTTP 方式，不用本地装包：

```
claude mcp add --transport http amap "https://mcp.amap.com/mcp?key=<key>"
```

也可以用本地 npx 方式，需要 Node.js 22.14 或更高版本：

```
claude mcp add amap -e AMAP_MAPS_API_KEY=<key> -- npx -y @amap/amap-maps-mcp-server
```

npm 包 0.0.8 版注册了 12 个工具：maps_geo、maps_regeocode、maps_text_search、maps_around_search、maps_search_detail、maps_direction_transit_integrated、maps_direction_driving、maps_direction_walking、maps_bicycling、maps_distance、maps_weather、maps_ip_location。远程服务的工具列表可能略有不同，接入后用 ToolSearch 搜 amap 确认实际工具名。

用法要点：
- 坐标参数是“经度,纬度”字符串，经度在前。
- 公交规划 maps_direction_transit_integrated 必须传 city 和 cityd。
- 驾车和公交结果都不含费用，用 `plan.mjs fare` 按返回的里程换算。
- 首次使用可用 maps_text_search 校准 pois.json 中景点和出入口坐标，并写回文件。

没有 key 时一切照常，只是耗时为估算。

## scripts/plan.mjs 速查

```
node <skill_dir>/scripts/plan.mjs list --zone Z1 --date 2026-12-05
node <skill_dir>/scripts/plan.mjs list --unverified
node <skill_dir>/scripts/plan.mjs info temple_of_heaven --date 2026-12-07
node <skill_dir>/scripts/plan.mjs eta forbidden_city summer_palace --mode metro --at 09:00
node <skill_dir>/scripts/plan.mjs matrix tiananmen_square,national_museum,forbidden_city,jingshan --mode walk
node <skill_dir>/scripts/plan.mjs order --start hotel_qianmen --pois tiananmen_square,national_museum,forbidden_city,jingshan --from 07:30 --pace normal --date 2026-10-02
node <skill_dir>/scripts/plan.mjs order --start hotel_xidan --end hotel_xidan --pois gongwangfu,beihai,shichahai --keep-order --stay shichahai=120 --pace slow --mode taxi --date 2026-12-19
node <skill_dir>/scripts/plan.mjs order --start hotel_xidan --end beijing_west --pois yonghegong,guozijian --keep-order --must-end 19:00 --date 2026-12-20
node <skill_dir>/scripts/plan.mjs days --from 2026-09-15 --to 2026-09-21 --pace slow --hotel hotel_qianmen --arrive 11:30@beijing_west --depart 14:00@beijing_west --pois temple_of_heaven,tiananmen_square,great_hall,forbidden_city,jingshan,mutianyu --fixed forbidden_city@2026-09-17 --must great_hall
node <skill_dir>/scripts/plan.mjs calendar 2026-10-01..2026-10-05
node <skill_dir>/scripts/plan.mjs fare --taxi-km 12.4 --at 23:10 --metro-km 9
node <skill_dir>/scripts/plan.mjs near beijing_south --n 6
node <skill_dir>/scripts/plan.mjs link forbidden_city
node <skill_dir>/scripts/plan.mjs html outputs/北京行程-2026-12-14-7天.md
```

地点可用 pois.json 的 id、名称片段，或“经度,纬度”（GCJ-02）。车站与酒店片区的锚点 id 见 pois.json 的 anchors。`link` 对有出入口的景点会额外给出每个门的导航链接，故宫这类单向景点请给午门的链接。

## 输出语言与语气

跟随用户语言。每天的表格之外用 2 到 3 句话讲清楚这一天为什么这样排（片区逻辑、体力分配、预约约束），让用户能自己调整。
