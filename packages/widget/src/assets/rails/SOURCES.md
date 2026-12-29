# Payment rail artwork

The widget uses brand SVGs from [Simple Icons 16.38.0](https://github.com/simple-icons/simple-icons/tree/16.38.0)
under CC0-1.0 for the SVG data. The npm version is pinned exactly. The founder
accepted the brand-terms risk on 2026-11-18 and approved using public brand SVGs,
monochrome by default and in the supplied brand colour when selected. Trademark
rights remain with the respective owners.

| Widget rail  | Simple Icons slug |
| ------------ | ----------------- |
| Alipay       | `alipay`          |
| Cash App     | `cashapp`         |
| Mercado Pago | `mercadopago`     |
| Monzo        | `monzo`           |
| N26          | `n26`             |
| PayPal       | `paypal`          |
| Revolut      | `revolut`         |
| Venmo        | `venmo`           |
| Wise         | `wise`            |
| X Money      | `x`               |
| Zelle        | `zelle`           |

Chime has no Simple Icons entry. `chime.svg` is Chime's wordmark (`#1EC677`) without
its ® sign, the letters' paths unchanged, on a square canvas as Venmo's is, from
[Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Chime_company_logo.svg)
(source chime.com; public domain as a text logo, still a trademark), taken 2026-12-26.

UPI and monobank have no icon in this release and no bundled official
fallback, so their tiles show the name and status. The Monzo, Revolut and Wise
SVGs take precedence over the previously bundled official wordmarks. Their
sources and the previous brand-terms audit are retained below.

## Previously bundled official artwork

| Rail      | Official source and guidelines                                                                                                                                                                                                                                 | Tile usage                                                                                                                                                                                                                                                                                                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `monzo`   | [Monzo press page](https://monzo.com/press), [2026 press kit and external style guide](https://downloads.ctfassets.net/ro61k101ee59/2zfabTQILrAL4IDPKjJQCm/ca5ed206d818d2cc45652043f1e984ce/Monzo-Press-Kit-2026.zip), guide pp. 7–8                           | Use Hot Coral on white or light backgrounds and Soft White on Hot Coral or Deep Navy. Keep the visible wordmark at least 20px tall on screen. Allow one Z-width within the holding space and one M-width to other content. The M is approximately 476px wide on the 808px-tall source canvas.                                                                   |
| `revolut` | [Revolut newsroom](https://www.revolut.com/news/), [press kit logo folder](https://drive.google.com/drive/folders/1gCOTfNVGfzQVm49-asTC3LBEpC0zH_5O), [official logo guidelines](https://developer.revolut.com/assets/oba/Revolut-Open-Banking-guidelines.pdf) | Use the black and white transparent primary wordmarks on contrasting backgrounds. Minimum digital width is 80px. Leave at least one R-width on each side. The manifest rounds the clearance up to 1.1 canvas heights.                                                                                                                                           |
| `wise`    | [Wise press page](https://wise.com/us/press), [official North American Logos media kit](https://newsroom.wise.com/en-NAM/assets/228784/), [official brand overview](https://wise.com/gb/blog/a-brand-for-everywhere-wise-unveils-bold-new-look)                | Use the dark green transparent wordmark (Frame 39263, asset 470455) on light backgrounds and the bright green transparent wordmark (Frame, asset 470456) on dark backgrounds. The public sources did not specify a numerical minimum or clearance. Keep the wordmark legible and allow at least half its visible height to adjacent content as a local default. |

## Previous brand-terms audit

| Rail          | Official source or guidelines                                                                                                                                                                                                           | Reason for exclusion                                                                                                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alipay`      | [Alipay+ online payment guidelines](https://docs.alipayplus.com/alipayplus/alipayplus/brand_guidelines_acq/brand_online_acq), [terms of use of trademarks](https://docs.alipayplus.com/alipayplus/legal/docs/trademark_merchant)        | The acceptance-mark terms limit use to approved acquiring partners and merchants through their acquiring partner. The Alipay+ network mark also identifies a different service from the Alipay wallet.     |
| `cashapp`     | [Cash App press kit](https://cash.app/press/assets), [trademark policy](https://cash.app/us/en/legal/copyright-trademark)                                                                                                               | Cash App requires permission to use its brand assets. The Cash App Pay integration artwork is for that product.                                                                                            |
| `chime`       | [Chime newsroom](https://www.chime.com/newsroom/), [Press Kit portal](https://brandfolder.com/portals/chime-press-kit), [Brand Bank](https://brandfolder.com/brand-bank), [Media Vault](https://brandfolder.com/brand-bank/media-vault) | The portal did not expose a downloadable logo. The Brand Bank and Media Vault require sign-in or an access request.                                                                                        |
| `mercadopago` | [Official logo downloads and guidelines](https://www.mercadopago.com.br/mp/logo-oficial), [developer terms](https://www.mercadopago.com.mx/developers/en/docs/resources/legal/terms-and-conditions)                                     | The official kit download page returned HTTP 403 from the worktree host across the Brazil, Mexico, Argentina and Colombia sites. The developer terms describe a separate grant limited to the integration. |
| `monobank`    | [mono business brand book](https://monobank.ua/knowledge-base/acquiring/online/brandbook)                                                                                                                                               | The guide supplies `plata by mono` online-acquiring artwork. A public kit for the monobank rail could not be verified.                                                                                     |
| `n26`         | [N26 media kit](https://n26.com/en-eu/press-about-us), [N26 Brand Elements](https://assets.ctfassets.net/q33z48p65a6w/6Dr8tgCPOwsIVUgPCBb9Y5/d8e80ce2a4e6c0c4b4306aa7004dd2d4/Brand_Elements.pdf)                                       | N26 limits its media-kit assets to editorial use. This rail appears in the widget's rail-name catalog.                                                                                                     |
| `paypal`      | [PayPal newsroom assets](https://newsroom.paypal-corp.com/media-resources?cat=3199), [US user agreement, Intellectual Property](https://www.paypal.com/us/legalhub/paypal/useragreement-full)                                           | PayPal requires prior written consent. The exception for PayPal-provided HTML logos directs traffic to PayPal and does not cover the bundled press-kit images.                                             |
| `upi`         | [NPCI November 2026 UPI brand guidelines](https://www.npci.org.in/uploads/BHIM_UPI_Brand_guideline_November_2026_075e44f4af.pdf)                                                                                                        | The guide limits its acceptance mark to the UPI payment ecosystem and distinguishes acceptance surfaces from transaction processing screens. No applicable standalone mark for this widget was verified.   |
| `venmo`       | [Venmo brand kit and guidelines](https://venmo.com/about/brand), [US user agreement, Intellectual Property](https://venmo.com/legal/us-user-agreement)                                                                                  | The public kit has light and dark wordmarks, and the user agreement requires prior written consent for logo use. It provides an exception for supplied HTML links that direct traffic to Venmo.            |
| `xmoney`      | [X Money site](https://money.x.com/en), [X brand toolkit](https://about.x.com/en/who-we-are/brand-toolkit)                                                                                                                              | The toolkit provides the general X logo. A public X Money kit or product-logo guidelines could not be verified.                                                                                            |
| `zelle`       | [Zelle trademark guidelines](https://www.zelle.com/zelle-trademark-guidelines)                                                                                                                                                          | The stylized mark requires a license from Early Warning or an authorized sublicense. Third-party text references are permitted under the guidelines.                                                       |
