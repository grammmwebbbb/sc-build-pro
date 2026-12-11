# Legacy Feature Inventory & Compatibility Map

This inventory comes from readable sections of the decoded legacy `index.js` and visible callback identifiers found in the legacy UI/source. The obfuscated `server.js`, `server_capture.js` and `github.js` prevent a reliable full inventory of every old web route and build parameter.

## Telegram commands found in the legacy source

| Legacy command | Rework behavior | Status |
|---|---|---|
| `/start` | Opens the main menu and user credit/role summary | Implemented |
| `/owner` | Owner-only panel entry point | Implemented |
| `/credit`, `/saldo` | Shows user credit balance and build costs | Implemented |
| `/redeem CODE` | Redeems a one-time/multi-use code subject to DB limits | Implemented |
| `/gencode credits max_uses [code]` | Creates redeem code | Implemented |
| `/listcode` | Lists redeem codes | Implemented |
| `/delcode CODE` | Deletes redeem code | Implemented |
| `/broadcast` | Forwards a replied message to known users, throttled | Implemented with Bot API behavior |
| `/forward` | Forwards a replied message to known users, throttled | Implemented with Bot API behavior |
| `/address ID` / reply | Shows account details | Implemented for numeric ID/reply target; username lookup is not reproduced |
| `/adduser ID ROLE` | Sets Telegram user role | Implemented; no legacy plaintext password issuance |
| `/deluser USERNAME` | Deletes Telegram user | Implemented |
| `/listuser` | Lists recent users, role and credits | Implemented |
| `/addcredit ID AMOUNT` | Adds credit | Implemented |
| `/owner_setup_github` | Explains environment-based GitHub setup | Reworked to `.env`; no token is accepted in chat |
| `/help`, `/panduan` | Displays help | Added/reworked |
| `/cancel` | Clears an active user input state | Added/reworked |
| `/build` | Selects Debug/Release, Genetik configuration and source ZIP/repository | Added/reworked |
| `/web2apk` | Starts validated website-to-WebView APK flow | Added/reworked |
| `/status` | Displays persistent queue state | Added/reworked |
| `/premium ID DAYS` | Issues signed Premium license | Added/reworked |

## Fixed callback identifiers found in legacy UI/source

| Callback identifier | Rework mapping |
|---|---|
| `start` | Main menu |
| `build` | Build source selection |
| `build_debug`, `build_release` | Flutter debug/release build mode |
| `build_genetik_debug`, `build_genetik_release` | Separate Genetik GitHub build configuration |
| `web2apk` | Web2APK flow |
| `status`, `cancel` | Persistent queue status/cancel |
| `admin_panel`, `owner_panel` | Role-checked owner/admin entry point |
| `reseller_panel` | Compatibility panel message; no separate reseller storefront workflow |
| `owner_products`, `products` | Owner product view and product catalog |
| `product_add`, `product_delete` | Routed to dashboard product management |
| `product_noop` | Safe informational callback |
| `product_cancel`, `product_cancel_payment` | Cancel informational callback |
| `product_buy_*`, `product_pay_dana_*`, `product_pay_qr_*` | Compatibility response only; no automated settlement integration |
| `product_acc_*`, `product_reject_*` | Owner-only compatibility response; no full payment order approval flow |
| `compress_base_start`, `compress_base_cancel` | ZIP compression flow/cancel |
| `check_function_start`, `check_function_cancel` | JavaScript syntax checker |
| `start_flutter_analyze` | Code analysis entry point |
| `test_function_start`, `test_function_cancel` | Code check compatibility route |
| `fix_function_start`, `fix_function_cancel` | Routes user to AI build-log autofix path; old interactive chooser is not reproduced completely |
| `fix_base_start`, `fix_base_cancel` | Same guarded AI autofix path |
| `copy_tampilan_start`, `copy_tampilan_cancel` | Dart UI source analysis using AI; not full source-to-source UI cloning |
| `photo_url_start`, `photo_url_upload`, `photo_url_cancel` | Temporary Telegram file link workflow |
| `mod_domain_start` | URL/domain replacement in project ZIP |
| `mod_color_start`, `mod_custom_color` | Color scan and replacement entry point |
| `mod_icon_start` | Launcher icon replacement |
| `mod_name_start`, `rename_all_name_start` | App name replacement |
| `enc_menu` | HTML/JS utility menu |
| `enc_html`, `enc_js` | Text transform entry points |
| `enc_html_base64`, `enc_html_obfuscate`, `enc_html_decrypt` | Base64/whitespace-transform/decode operations; not a hardened commercial code obfuscator |
| `cancel_enc` | Clears encode/decode state |
| `feedback_start`, `feedback_cancel` | User feedback intake stored in SQLite |
| `bug_report_start`, `bug_report_cancel` | Bug report intake stored in SQLite |
| `bug_accept_*`, `bug_reject_*` | Admin changes report status |
| `feedback_reply_*`, `feedback_reply_cancel` | Feedback reply is dashboard-oriented/compatibility only; Telegram reply workflow is not complete |
| `check_join` | Returns to menu; mandatory membership verification is not asserted |

## Dynamic callback prefixes and partial compatibility

The source included dynamic callback families:

- `enc_js_*`
- `fix_function_pick:*`
- `test_function_pick_*`
- `mod_pickurl_*`
- `mod_preset_*`
- `photo_url_provider_*`
- `photo_url_select_*`
- `product_buy_*`
- `product_pay_dana_*`
- `product_pay_qr_*`
- `product_acc_*`
- `product_reject_*`
- `feedback_reply_*`
- `bug_accept_*`
- `bug_reject_*`

The new bot preserves the visible menu routes and relevant prefixes where safe, but some former interactive branches now show an explanatory message or rely on the dashboard. Exact callback payload values and server-side payment/provider operations cannot be proven from the opaque web/GitHub sources.

## Flutter modification function inventory

The old readable `fluttermod.js` export surface was mapped to the new `src/services/flutter/modifier.js` service:

- `replaceDomainInZip`
- `scanUrlsInZip`
- `scanDominantColors`
- `replaceColorInZip`
- `replaceIconInZip`
- `scanIconTargets`
- `replaceAppNameInZip`
- `COLOR_PRESETS`
- `isValidHex`

The replacement service adds stricter package name, app name, endpoint and icon checks. ZIP edits are restricted to recognised source/resource files and safe image formats.

## Legacy data mapping

| Old file | New storage |
|---|---|
| `users.json` | `telegram_users` |
| `stats.json` | `app_stats` using `legacy_` prefix |
| `data/user.json` | `panel_users` |
| `data/products.json` | `products` |
| `data/premium.json` | `premium_users` |

Duplicate Telegram user IDs are merged using the unique `telegram_users.user_id` key. The original private user list is not distributed with the rework ZIP; the migration script imports it from the old archive path supplied by the operator.

## Explicit non-parity items

- Full old web dashboard route-by-route parity cannot be asserted because legacy web source is deeply obfuscated.
- The legacy `github.js` was not reliably deobfuscated; exact undocumented workflow inputs and API calls may be missing.
- Automated QR/DANA payment collection, payment verification, product approval and settlement are not delivered as a live payment system.
- Some legacy multi-step function selector, provider selector and feedback reply callbacks are not fully reproduced.
- Any behavior depending on old Telegram MTProto/`teleproto` internals may differ from the Bot API implementation.
