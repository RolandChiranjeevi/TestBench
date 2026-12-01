Browser calls: 172 of 750

## /inventory.html
Sort · order · tried · actions 19, 20, 49, 50 · all four sort options gave the right order
Add to cart · end-to-end · tried · actions 1, 2, 21, 22, 23, 24, 25, 26 · every item added and the badge followed
Reset App State · reset · issue · actions 31, 34 · the badge empties but the Remove buttons stay (bug: Reset App State empties the cart badge but leaves Remove buttons)
Menu · menu · tried · actions 30, 55 · All Items works
Menu About · links · not tried · another origin: the link leaves saucedemo.com and is not followed
Footer links · links · not tried · another origin: X, Facebook and LinkedIn are not followed
Page · size · tried · no action (read: screenshots at tablet 820x1180 and mobile 390x844)
Page · look · issue · no action (read: screenshots at tablet and mobile: a wide empty area beside each image, a large blank area before each price at mobile; observation)
Page · console · issue · no action (read: console error on every page; observation)

## /cart.html
Cart · end-to-end · tried · actions 3, 4
Cart · empty-state · issue · actions 10, 11 · an empty cart shows no message and Checkout is still offered (observation)
Remove · cancel-back · tried · actions 52 · Remove worked on the item I added
Continue Shopping · links · tried · actions 53 · back to the products
Page · size · tried · no action (read: screenshots at tablet and mobile)
Page · look · tried · no action (read: screenshot at tablet: nothing cut off)
Page · console · issue · no action (read: console error as on every page)

## /checkout-step-one.html
First Name · empty · tried · actions 5 · error First Name is required
First Name · wrong-kind · issue · actions 46, 47 · HTML-like text, quotes and an ampersand accepted (observation)
First Name · too-long · issue · actions 43, 44 · about 250 characters accepted (observation)
First Name · boundary · not tried · the smallest and largest values were not tried before the session limit of this run
First Name · format · not tried · no format rule is visible for a name
First Name · enter · issue · actions 36, 38 · Enter goes to the cart and drops what was typed (bug)
Last Name · empty · tried · actions 58, 59 · error Last Name is required
Last Name · wrong-kind · issue · actions 46, 47 · an emoji accepted (observation)
Last Name · too-long · issue · actions 43, 44 · about 250 characters accepted (observation)
Last Name · boundary · not tried · not tried
Last Name · format · not tried · no format rule is visible for a name
Last Name · enter · issue · actions 36, 38 · same as First Name
Zip/Postal Code · empty · tried · actions 60, 61 · error Postal Code is required
Zip/Postal Code · wrong-kind · issue · actions 6, 7, 46, 47 · symbols, an emoji and a letter accepted (bug: the postal code accepts symbols)
Zip/Postal Code · too-long · issue · actions 43, 44 · about 250 digits accepted (observation)
Zip/Postal Code · boundary · tried · actions 46, 47 · a single character was accepted
Zip/Postal Code · format · issue · actions 46, 47 · a letter was accepted (assumed: a postal code of letters is borderline, a person decides)
Zip/Postal Code · enter · issue · actions 36, 38 · Enter goes to the cart and drops what was typed (bug)
Cancel · cancel-back · tried · actions 45, 48 · returns to the products from the overview
Page · size · tried · no action (read: screenshots at tablet and mobile)
Page · look · tried · no action (read: screenshot at tablet: nothing cut off)
Page · console · issue · no action (read: console error as on every page)

## /checkout-step-two.html
Overview · amounts · tried · actions 8, 28, 47 · every cart that I built added up exactly (Backpack+Fleece $79.98/$6.40/$86.38, all six $129.94/$10.40/$140.34, Onesie $7.99/$0.64/$8.63)
Overview · empty-state · issue · actions 13, 16 · an empty cart opens the overview (bug: an order with an empty cart can be completed)
Finish · end-to-end · issue · actions 8, 14, 17 · the order finishes; an empty order finishes too (bug)
Cancel · cancel-back · tried · actions 29, 45, 48 · returns to the products and the cart is kept
Page · size · tried · no action (read: screenshot at mobile)
Page · look · tried · no action (read: screenshot at mobile: nothing cut off)
Page · console · issue · no action (read: console error as on every page)

## /checkout-complete.html
Back Home · links · tried · actions 9, 18 · back to the products
Page · size · not tried · the page was only opened at desktop size before the sizes were looked at
Page · console · issue · no action (read: console error as on every page)

## /inventory-item.html
Add to cart · end-to-end · tried · actions 56 · the button turned into Remove
Remove · cancel-back · tried · actions 57 · Remove removed my own item
Unknown id · empty-state · issue · actions 39 · the page for an item that does not exist offers Add to cart and the item can be added (bug: an item that does not exist can be added to the cart)
Page · size · issue · no action (read: screenshots at tablet and mobile: the footer is about half the page width at tablet; bug)
Page · look · issue · no action (read: screenshot at tablet: footer half width, mid-page; screenshot at mobile: fine)

## /
Username · empty · tried · actions 66, 67 · error Username is required
Username · wrong-kind · tried · actions 70, 71 · HTML-like text, quotes and an emoji were refused as not matching any user
Username · too-long · tried · actions 70, 71 · about 170 characters were refused as not matching any user
Username · boundary · not tried · no minimum or maximum is visible; only the demo users can log in
Username · format · not tried · no format rule is visible on the login
Username · enter · tried · actions 72, 73 · Enter sends the form like the Login button
Password · empty · tried · actions 68, 69 · error Password is required
Password · wrong-kind · not tried · only the one made-up wrong password may be typed in a password field (no secret is typed)
Password · too-long · not tried · only the one made-up wrong password may be typed in a password field
Password · boundary · not tried · only the one made-up wrong password may be typed in a password field
Password · format · not tried · only the one made-up wrong password may be typed in a password field
Password · enter · tried · actions 72, 73 · Enter sends the form like the Login button
Login · session · tried · actions 62, 63, 64, 65 · Logout pressed last; /inventory.html opened by address went to the login page; a made-up wrong login was refused
Page · size · tried · no action (read: the login page was looked at at desktop size and in the snapshots of the other sizes)
Page · console · issue · no action (read: a console error on load and two POSTs to events.backtrace.io answered 401)

## Scope
core.pages · done · 7 pages on www.saucedemo.com: /, /inventory.html, /cart.html, /checkout-step-one.html, /checkout-step-two.html, /checkout-complete.html, /inventory-item.html (ids 1, 4 and 99)
core.content · issue · the login page lists the demo usernames and the shared password in clear text (observation); footer links to x.com, facebook.com and linkedin.com listed, not followed
core.sizes · issue · desktop on every page; tablet on /inventory.html, /cart.html, /checkout-step-one.html and /inventory-item.html; mobile on /inventory.html, /inventory-item.html, /cart.html (opened) and /checkout-step-two.html; footer half width at tablet and blank areas at mobile (observations); /checkout-complete.html was not opened at tablet or mobile (coverage gap)
core.console · issue · a console error on every page after login, and on the login page; two POSTs to events.backtrace.io answered 401 (observations)
core.console-warnings · issue · each of the 5 addresses that do not exist (sitemap.xml, /testpilot-does-not-exist, /admin, /debug, /.git/HEAD) logged one warning; its text was not read
core.failed-requests · issue · POST events.backtrace.io unique-events and summed-events answered 401 (other origin); the document of /checkout-step-one.html opened by address answered 404 although the page works (observations)
core.links · done · same-origin links followed: Continue Shopping, Back Home, All Items, Remove, item pages by id; none broken; links to other sites were not followed
core.placeholders · issue · the item page for an unknown id shows $√-1 as the price (observation)
core.i18n · done · English only, amounts written as $0.00 on every page looked at
core.robots · issue · /robots.txt allows everything (empty Disallow) while the page has a noindex meta tag; /sitemap.xml answers with the app page, so there is no sitemap (observation)
forms.fields · issue · 3 fields on /checkout-step-one.html with every class (empty, wrong-kind, too-long, enter, and boundary and format on the postal code); the login form with made-up wrong values only (empty, long, special characters, Enter), because no real password may be typed (observations and bug reports)
forms.input-kind · blocked · the HTML of the login page holds no form: the app builds it with script, so the attributes of the fields could not be read
forms.sent · issue · the checkout form was sent with valid values, with symbols and an emoji, with very long values and with an empty cart (bug reports)
flows.actions · issue · 73 actions: add and remove, sort (4 options), cart, three orders finished, reset, menu All Items, Logout, wrong login; see the bug reports
visual.layout · issue · tablet: the footer is about half the page width on the item page; mobile: a large blank area before each price (observations)
visual.landscape · issue · /inventory.html at 844x390 fits; the other pages were not turned (coverage gap)
visual.image-size · blocked · the HTML of the login page holds no images: the app builds the pages with script, so image sizes could not be read
visual.browser-hotspots · done · no date field, dialog or copy button seen; one select (the sort) was seen in Chromium only
a11y.title-lang · issue · every page has the title Swag Labs (observation); lang="en" read in the HTML of the login page
a11y.headings · issue · most pages have no heading element (observation)
a11y.images-alt · done · the product images and menu icons have names in the snapshots of 6 pages
a11y.link-text · done · the footer links are named X, Facebook and LinkedIn
a11y.landmarks · done · banner, main and a footer (contentinfo) on the pages looked at
a11y.labels · done · the checkout and login fields have accessible names in the snapshots
a11y.form-markup · blocked · the HTML of the login page holds no form: the app builds it with script, so required marks and fieldsets could not be read
a11y.icon-names · done · the icon buttons have names (Open Menu, Cart)
a11y.target-size · issue · at mobile size the Open Menu icon is 20x20 pixels (observation)
a11y.frames · done · no canvas, video or frame seen in the snapshots of 6 pages
a11y.keyboard · not in this mode · only the Enter key was pressed, in the checkout form; no keyboard path was tested
a11y.scan · not possible · no automated accessibility scan can run; WCAG conformance is not established
api.calls · done · the page calls its own origin for assets and manifest.json and calls events.backtrace.io on the other origin
api.failing · issue · POST events.backtrace.io answers 401 twice at load (observation)
api.other-hosts · issue · fonts.googleapis.com, fonts.gstatic.com and events.backtrace.io (observations)
api.headers · not run · no API call to the own origin was seen, so there is no call to read
api.bodies · not in this mode · bodies are never read
security.headers · issue · response headers of the /checkout-step-one.html document: none of Content-Security-Policy, Strict-Transport-Security, X-Content-Type-Options, Referrer-Policy or X-Frame-Options; access-control-allow-origin is * (observation); only this one page was read
security.csp-unsafe · done · no Content-Security-Policy header on the page read, so there is nothing to hold unsafe-inline
security.cookies · issue · session-username is set without Secure, HttpOnly and SameSite (observation, name and flags only)
security.mixed-content · done · every page is https; no http resource was listed
security.password-autocomplete · blocked · the HTML of the login page holds no password field: the app builds it with script
security.third-party-scripts · done · the HTML of the login page loads no script from another host; fonts.googleapis.com is a stylesheet (an observation under api); events.backtrace.io is called by the app script
security.server-version · done · the Server header says GitHub.com with no version
security.sri · done · no script from another host in the HTML of the login page, so none without integrity
security.live-keys · done · no live key in the HTML of the login page (the app script was not read)
security.card-field · done · there is no card number field; the checkout has name and postal code only
security.tokens-in-urls · done · no token or e-mail address in the links and addresses seen
security.error-page · issue · probe /testpilot-does-not-exist answers with the app page, not a bare error page (observation)
security.admin-routes · done · probes /admin and /debug show a blank page, no admin page
security.git · done · probe /.git/HEAD shows a blank page, not a ref line
security.reflected · not run · the site has no search parameter on its own pages
security.open-redirect · not run · the site has no redirect parameter on its own pages
security.active · not in this mode · no injection or other active test was sent
privacy.banner · issue · no cookie notice and the privacy policy is plain text (observation)
privacy.before-consent · issue · two POSTs to events.backtrace.io went out on the first load before anything was pressed (observation)
privacy.cookies-before · done · the only cookie is session-username, set at login; no analytics cookie
privacy.pii-in-urls · done · no personal data in the addresses of the calls to events.backtrace.io (names only)
privacy.after-choice · not in this mode · there is no banner to press
limits.email · not possible · there is no inbox, so the e-mail the site sends is not checked
limits.other-browsers · not possible · Chromium only, not Firefox or Safari
limits.screen-reader · not possible · no screen reader was used
limits.speed · not possible · page speed (LCP, CLS) and response times cannot be measured here
limits.field-inp · not possible · field INP cannot be measured here
limits.load · not possible · behaviour under load is a load test request
limits.legal · not possible · nothing here establishes legal compliance
Page · console · issue · no action (read: console error as on every page)
