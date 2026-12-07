# beijing-trip：北京旅游行程规划 skill

给 Claude Code 用的 skill。说一句“帮我规划北京行程”，它先用三屏问题面板问清节奏、交通、酒店、同行人、日期、到离站点与时间、必去与排除，然后排出分日行程：每段路怎么走、花多久，哪些票什么时候抢，哪天哪些馆闭馆，酒店住哪一片，出发前还要复查什么。不推荐餐厅，只留用餐时间。

## 安装
需要 [Claude Code](https://claude.com/claude-code) 和 Node.js 18 或更高版本。

把本仓库放到 `~/.claude/skills/beijing-trip`：

```
git clone https://github.com/ffzdshz/BeijingTripSkill.git ~/.claude/skills/beijing-trip
```

不用 git 的话，点本页的 Code → Download ZIP，解压后把文件夹改名为 `beijing-trip`，放进 `~/.claude/skills/`。

## 使用
在 Claude Code 里说“帮我规划北京行程”“下个月带爸妈去北京玩 4 天”之类即可。行程保存在当前工作目录的 `outputs/` 下，每份两个文件：

- `北京行程-{起始日期}-{天数}天.md`：完整行程，含预约表、预算、出发前复查清单。
- 同名 `.html`：每天一张行程卡，上方是当天路线地图（高德底图，直线示意），下方是时间表。用浏览器打开，需要联网。

## 内容
| 路径 | 内容 |
|---|---|
| `SKILL.md` | 流程、节奏表、硬规则 |
| `references/` | 问询流程、82 个景点的数据库 pois.json、片区组合、车站机场、交通规则、酒店片区、日历与节假日、复查清单、本地知识 |
| `scripts/plan.mjs` | 日内排序与核对、分天参考、闭馆日历、距离耗时估算、高德导航链接、HTML 行程卡。无依赖 |
| `templates/` | 行程模板、没有问题面板时用的问询表 |

## 可选：接入高德地图
路程时间默认是估算。接入高德地图 MCP 后改用真实路线，key 在高德开放平台申请（Web 服务类型）：

```
claude mcp add --transport http amap "https://mcp.amap.com/mcp?key=<你的key>"
```

## 数据说明
82 个景点于 2026-11-17 联网核验，条目里有核验日期和来源；部分条目仍有冲突或未确认的内容，写在 `verify` 字段，行程里会注明“以官方为准”。节假日覆盖 2026 与 2027 年。开放时间、票价、预约规则随时会变，出发前请以官方公告为准。

`references/local-knowledge.md` 是留给你自己填的本地经验，优先级高于其他所有资料。

## 给其他 AI 用
skill 按 Agent Skills 格式写成，能执行命令的 AI 工具（Codex CLI、Gemini CLI 等）可以读，把整个文件夹拷到对方的 skills 目录即可。网页聊天类 AI 跑不了 `plan.mjs`，只能把 references 当资料用。喂给对方时附上这段说明：

```
这是为 Claude Code 写的 skill（beijing-trip），请按你的环境改写后使用，规划逻辑和规则不要改：
1. SKILL.md 里的 <skill_dir> 指 SKILL.md 所在的文件夹，脚本是 <skill_dir>/scripts/plan.mjs，需要 Node.js 运行。
2. AskUserQuestion 是 Claude 的问题面板工具。你没有的话按 SKILL.md 第 1 步用 templates/intake-form.html 问询表。
3. SendUserFile 是 Claude 发文件的工具。你没有的话，把生成的 md 和 html 文件路径告诉用户。
4. WebSearch、WebFetch 是联网工具，换成你自己的联网搜索；没有就按 SKILL.md 写明“未做联网核验”。
5. 高德 MCP 的工具名在 Claude 里以 mcp__amap__ 开头，你那边以实际接入的名字为准；没接就用 plan.mjs 估算。
6. 输出存到当前工作目录下的 outputs/。
```

## 许可证
[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/deed.zh-hans)：可以使用、修改、转发，须署名，不得用于商业目的。见 [LICENSE](LICENSE)。
