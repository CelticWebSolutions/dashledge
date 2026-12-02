# Settings design: type and spacing

Dashledge Settings (`ui/settings.html`, styled by `ui/settings.css`) uses one type scale and one spacing scale. They are CSS custom properties on `.settings`, at the top of `ui/settings.css`. Use the tokens, not new literal sizes. When something needs a size the scale doesn't have, change the scale here and in the tokens, or add it to the exceptions below with a reason.

These rules cover Settings only. The Edge dashboard and widget views follow AGENTS.md → Widget design principles, and `ui/workbench.css` also styles the dashboard, so don't change it for Settings.

## Type

| Role | Token | Size / line height | Used for |
|---|---|---|---|
| Page title | `--text-title` | 26px / 1.15 | The `h1` of each tab and widget page |
| Heading | `--text-heading` | 18px / 1.3 | Panel and card headings (`h2`), card titles, Overview values |
| Body | `--text-body` | 16px / 1.45 | Running text, buttons, inputs, names in rows |
| Secondary | `--text-secondary` | 15px / 1.45 | `p.sub`, descriptions, labels in the placement panel |
| Caption | `--text-caption` | 14px / 1.45 | `small`, field labels, help and hint lines, statuses |
| Meta | `--text-meta` | 13px | Chips and badges, addresses and paths (monospace), counts |
| Micro | `--text-micro` | 12px | Page numbers, compact counts. Nothing in Settings is smaller |

- Body and secondary text use a line height of 1.45 (`--leading-body`), headings 1.3 (`--leading-heading`). Never set a line height below 1.25 on text that can wrap.
- A caption never sits under a larger caption. On the author bar, for example, the path is meta (13px) and its hint caption (14px), not a smaller hint under a bigger path.

## Spacing

| Token | Value | Used for |
|---|---|---|
| `--space-xs` | 4px | Lines inside one item: a row's name, details and address |
| `--space-s` | 8px | A label above its control. A title above its badges. Chips beside each other |
| `--space-m` | 12px | A heading above its content. A group of lines above its button |
| `--space-l` | 16px | Between blocks on a page: badges, banners, panels. Between fields in a form |
| `--space-xl` | 24px | Dialog padding |
| `--panel-pad` | 20px | Inside every panel and card |

- **No text touches a control.** Text directly above or below a button, select, input, chip row or list has at least `--space-s` between them.
- **One rhythm per page.** Blocks stacked on a page are `--space-l` apart, whatever they are. A page that needs more separation uses a heading, not a bigger gap.
- **Lists of rows:** each row is at least 52px tall, its text and controls share one centre line, and a status line under a row (a Test result) sits on a line of its own.

## Chips

Every chip, badge and tag in Settings is `--chip-h` (26px) tall with meta (13px) text. Status badges (`.market-badge`) and connection tags (`.service-type`, `.service-default`) are round. Scope tags (`.scope-tag`) are square, at the same height. A chip row sits `--space-s` under the title it describes.

## Exceptions

These display sizes are deliberate. Keep them off the scale:

- Pages & layouts: the page name (28px) and the page-step arrows (22px).
- Desktop: the ⌥ Option and drag keys (22px) and the pin "+" (24px).
- The top bar: the wordmark (19px) and the tabs (17px).
- The live Edge preview, the Run-DMD player and anything inside a widget frame. They render the widget's own design.
- The cream placement panel and the cream Desktop map. Their colours follow the theme blocks in `settings.css`, but their spacing uses the tokens.

## Checking a change

Measure the change instead of judging it by eye. In the browser preview or the app's web inspector:

1. List the font sizes on each tab, leaving out the live preview. Every size should be on the scale or in Exceptions.
2. Measure the gaps between stacked blocks on the page: they should all be `--space-l`.
3. Look for text that is closer than `--space-s` to a control above or below it.
4. Measure every chip's height: 26px.

Check Overview, Edge (with a section selected), Desktop, Widgets (Installed, Plugin Directory and a widget's page), Connections, This Mac (Display & touch, Appearance, Voice), Updates, and the dialogs: the connection form, Place, the install sheet and the connector log.
