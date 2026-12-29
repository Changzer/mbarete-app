# Export rebate dossier (退税/免税单证包)

One folder per customs declaration, holding what the accountant files a VAT
rebate or exemption with. The app never files anything; it collects the
documents against the accountant's checklist, tells you what is missing or
risky, and exports the folder she asked for, named by the 报关单号.

## Customs supervision: 0110 and 1039 are separate

Every order has an independent customs regime (`undecided | 0110 | 1039`) and
tax treatment (`undecided | rebate | exempt`). Migration 0047 backfills existing
orders to **0110**, the route their existing documents already assumed; newly
created orders default to **undecided**. A `1039 + rebate` combination is refused
by the server action and database constraint. Selecting 1039 selects exemption;
returning to 0110 reapplies the ordinary general-trade checks without assuming
rebate eligibility.

The general-trade checklist and rules below apply to **0110 only**. In
particular, a missing purchase fapiao under 1039 does not produce the 0110
`no_fapiao_deemed_domestic` risk. No fapiao is not evidence of 1039 eligibility:
transaction and product-recognition evidence are still required.

### 1039 market-procurement evidence pack

This is an internal evidence checklist, **not** the 19-item general-trade
rebate/exemption filing list:

| Evidence | When it blocks completeness |
|---|---|
| 报关单 / customs declaration | Always required once it exists. |
| 市场采购交易清单／交易流水记录 | Always required, together with the transaction number. The number alone is not a substitute for the file. |
| 市场采购商品认定记录 | Always required; the app never infers recognition. |
| 市场采购贸易经营者备案凭证 | Required operator/company evidence. |
| 市场采购出口免税申报记录 | Required once `exportDate` is present; not yet applicable before export. |
| 委托代理出口货物协议 | Required only when `market_agency_export = true`. |
| 代理出口货物证明 | Required only when `market_agency_export = true`. |

Selecting 1039 records an actual route, not eligibility for a factory-direct
purchase, an address, multiple suppliers, or an HS code. Editing it after a
declaration number exists changes only the app record, not the filed customs
declaration. There is no automatic simplified declaration or chapter-level
aggregation; real order lines remain in the workbook for the broker.

After export, the reminder is the following month's VAT filing period
(`出口报关次月的增值税纳税申报期`), stored as `YYYY-MM`. The app does not invent an
exact day, show the rebate FX deadline, or apply the general-trade 36-month and
10-year wording to 1039.

1039 ZIPs use a separate catalog and bilingual README and manifest **version 2**,
including `customsRegime` and `marketTransactionNo`. Existing 0110 files retain
their names and digest semantics; version 2 does not change the digest of the
same 0110 document bytes.

**Boundary:** the app still models one customs declaration/dossier per order. A
customer order needing separate 0110 and 1039 declarations is not supported and
must be handled by a separate declaration-level project, not by silently mixing
regimes or splitting a 1039 declaration to evade its ceiling.

## The 0110 rules it follows (effective 2026-01-01)

- 《财政部 税务总局关于出口业务增值税和消费税政策的公告》(2026年第11号) — policy;
  replaced 财税〔2012〕39号.
- 《出口业务增值税和消费税退（免）税管理办法》(国家税务总局公告2026年第5号) —
  procedure; replaced 2012年第24号 and absorbed 2022年第9号 on filing documents.
- Business declared on or before 2025-12-31 keeps the old rules.

What that means for a trading company (外贸企业, 免退税办法):

| Regime | Purchase fapiao for the goods | Effect |
|---|---|---|
| 出口退税 rebate | 增值税专用发票, 13% or 3% | Export free of VAT, input VAT refunded. A 3% special invoice caps the rebate at 3%. |
| 出口免税 exemption | 免税增值税普通发票 (any legal purchase voucher) | Export free of VAT, no refund, input VAT to cost. Must still be declared as exempt. |
| no fapiao | none | Not a regime. 2026年第11号 第七条 treats the export as a domestic sale (视同内销, 13% VAT on the sale). The card flags it as a risk. |

Deadlines, all from the export date on the declaration:

- Routine claim by 30 April of the following year, with the foreign exchange
  received by then for a rebate (contract-scheduled later receipt is allowed
  up to 36 months).
- Absolute limit 36 months: an export not declared as rebate or exemption by
  then is taxed as a domestic sale. An undecided regime with an export date
  set is therefore shown in red.
- Filing documents (备案单证: contracts, transport documents, customs agency
  documents) go on file within 15 days of the claim, with an index, and are
  kept **10 years** (was 5). Paper, imaged or digital retention is lawful; on
  inspection digital documents are printed, stamped and signed as consistent
  with the originals.
- Giving up a rebate or exemption locks the company out of re-applying for 36
  months, so the regime is a real decision.

## The 0110 checklist

The accountant's sheet, 《出口退税/免税-单证资料表》, item by item. The list
is identical for a rebate and an exemption; only item 6 changes.

| # | 目录 | Responsible | Notes |
|---|---|---|---|
| 1 | 报关单 | 货代 | |
| 2 | 委托报关协议 | 货代 | note quantity/weight and origin; broker stamp |
| 3 | 无纸化放行通知书 | 货代 | |
| 4 | 提单 | 货代 | |
| 5 | 出口发票 | 会计 | |
| 6 | 进项发票 | 工厂 | **退税: 13%/3% 专票 · 免税: 免税普票** — the only regime difference |
| 7 | 装箱单 | 货代/企业 | |
| 8 | 形式发票 | 系统 | generated from the order when the pack is exported; upload a signed copy to replace it |
| 9 | 外销合同 | 企业 | |
| 10 | 购货合同 | 工厂/企业 | |
| 11 | 国内运费发票 | 企业 | |
| 12 | 国际运费发票 | 货代 | |
| 13 | 运费明细 | 货代 | |
| 14 | 收汇结汇水单 | 企业 | 网银下载 |
| 15 | 运费水单 | 企业 | 网银下载 |
| 16 | 工厂付款水单 | 企业 | 网银下载 |
| 17 | 出入库单 | 企业 | |
| 18 | 贸易往来记录 | 企业 | optional supporting evidence |
| 19 | 视频 | 企业 | optional; mp4/mov/webm up to `DOSSIER_VIDEO_MAX_MB` (default 250) |

Header fields stored on the order: customs regime, tax regime, 报关单号 (18 digits),
外销合同日期, 工厂合同日期, 入库日期, 出库日期(申报日期) = the export date. For 1039,
`market_transaction_no` and `market_agency_export` are stored separately and all
changes keep translated old/new history.

## Where it lives

- **Order detail → Rebate dossier card.** Regime selector, header fields, the
  nineteen rows with a state and an upload each. Editable on any order
  status: these facts arrive after confirmation. Every header change is
  written to the order's history with old and new values.
- **Uploads** land in `order_documents` with the item's `kind`; the input
  invoice also carries `fapiao_type`. Videos go through
  `POST /api/orders/:id/dossier-video` because of their size.
- **AI sorting**: with either provider configured, the batch picker accepts up
  to ten documents (100 MB total). Images use the provider's vision API. With
  Moonshot, PDF/Word/Excel files use file-extract; with Anthropic, PDFs use
  Claude's native PDF input and DOCX/Excel text is extracted locally first.
  Only high-confidence catalog matches are filed automatically; a supplier
  invoice also needs a recognized fapiao type. Uncertain files are stored as
  `kind: "other"` with `ai_review` metadata and stay out of checklist totals,
  ordinary attachments, and accountant exports. Their review cards retain the
  AI reason and up to three catalog suggestions across page reloads. A user
  can open the stored file, choose any uploadable item (and the fapiao type
  when required), and file it without a second upload; assignment atomically
  clears `ai_review` and logs `source: "ai_review"`. Admins can discard a
  pending file through the ordinary document-deletion permission.
  Temporary remote files are deleted after use, and AI-filed rows carry
  `source: "ai"` in the order history. Classification never chooses the tax
  regime or decides that the dossier is legally complete; the existing
  checklist rules still make that calculation from the stored documents.
- **Export**: `GET /api/export/dossier?order=<id>` (admin, finance module,
  10 per hour). The zip's root folder is the 报关单号 (else `order_<number>`):

  ```
  <报关单号>/
    00_单证目录.xlsx      the sheet, ticked ✓/✗, with the file names
    01_报关单_<original>  … numbered by item; missing items are absent
    08_形式发票_<order>.pdf   generated when no signed copy was uploaded
    README.txt            bilingual: regime, item 6 meaning, deadlines, 10-year retention
    manifest.json         SHA-256 per file and a digest over the numbered files
  ```

  The digest covers the numbered documents only, so regenerating the pack
  from the same files gives the same digest.

## Not built, on purpose

No 应退税额 estimate (专票不含税金额 × 退税率), no filing with the
电子税务局 or 单一窗口, no 9610/综试区 flows, no locking of a dossier after
export. The pack is evidence, not a submission.
