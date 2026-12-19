# First version: what a first build must have

Check each line before you call the first version done. Tick it or say why not.

## Every product with screens
- [ ] Nothing is clipped and nothing scrolls sideways at phone width (390 px).
- [ ] The app area uses the width of the screen; it is not boxed into a narrow column.
- [ ] Body text meets AA contrast (4.5 to 1) against its background.
- [ ] A warning about something that cannot be undone is the strongest thing on its screen.
- [ ] A destructive action asks the person to type a word before it runs.
- [ ] An error is said in words, next to the field it belongs to.

## Accounts
- [ ] Wherever "Log in" stands in the top bar, a sign-up action stands beside it.
- [ ] Where a password is made, a live strength meter shows as the person types.
- [ ] A secret that cannot be recovered comes with a recovery code, offered as a download when it is created.

## A paid web app
- [ ] A public landing page at `/` says what it is, who it is for, and has the sign-up action.
- [ ] A pricing page exists, and the app has an honest upgrade path; a checkout not yet built says so.
- [ ] The scaffold's security headers are kept, and `poweredByHeader` is `false`.
- [ ] Unit tests cover the core logic, and one smoke test covers the main path.

## Any public web page
- [ ] The page has a title and a description that say what it is.
- [ ] Open Graph (og) tags are set, so a shared link shows a title, a description and an image.
- [ ] A canonical link names the page's one address.
- [ ] `robots.txt` and `sitemap.xml` come from the app's own metadata routes.
