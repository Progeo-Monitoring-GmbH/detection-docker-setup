# ProGeo Monitoring Platform – Change Requests from Review Call

> **Archived 2026-12-03.** 42 of 45 items are done. The three open ones are in [../todo/review_call_open_items.md](../todo/review_call_open_items.md).

**Context for the implementer:** Priority is the **customer view** (what users see via "View as normal user"). Several screens will also be shown to visitors at trade fairs, so customer-facing pages must look consistent and be robust against misclicks.

**Roles (target model):**
- **Superadmin** – ProGeo staff, full access
- **Customer Admin** – can view objects and invite/manage users for their account
- **Customer Viewer** – read-only access to their objects

Apply ProGeo CI throughout (orange/grey; **no yellow**). All UI strings must be translated (DE/EN); no hard-coded English in the German UI.

---

## 1. Object Management (Locations Overview)

- [x] Move the search bar out of its current position at the very top and place it directly above/in the header of the object list.
- [x] Restyle the object list and the other controls on this page to match the design system used on the rest of the platform (applies to the customer view too).
- [x] Favorite star: replace yellow with ProGeo orange or a filled grey.
- [x] Translate the heading "Locations Overview" in the German UI (audit the page for other untranslated strings).
- [x] Remove "Backup" from the customer view (staff only, or remove entirely).
- [x] **Bug:** opening a project sometimes requires a double click or clicking a specific spot. A single click anywhere on the row must open the project.

## 2. User Profile Menu

- [x] Show the user's **first and last name** instead of the login/username.
- [x] Remove the "Messenger" / ProGeo-Chat (Matrix) section from the profile.
- [x] Mobile number: split into a **country code dropdown** plus a number field, validate input and store in E.164 format. Apply the same component to **all** phone fields (incl. Object Info contacts).
- [x] "Request access to another project": render as a proper **button**, not a text link. Replace the text "Please contact your ProGeo project manager" with a simple form (object/project name + optional message) that sends the request to ProGeo staff.
- [x] "Change password": render as a button.
- [x] Two-factor authentication: use the same pattern as "Change password", i.e. one button "Set up two-factor authentication" that opens the setup dialog (incl. current-password step).
- [x] "Delete account": currently shows "Please contact ProGeo support" for customers. Implement self-service deletion with a confirmation dialog. (The dialog already appears for staff, so the customer path is a bug.)
- [x] Logout: add a confirmation dialog ("Do you really want to log out?") to prevent misclicks.
- [x] Privacy policy link: open in a **new tab**.
- [x] QA: verify that changing the language switches the entire platform.

## 3. Project View – Status / Heatmap

- [x] Favorites: remove the small star in the header (no double star). Keep the large favorite toggle; the header just reads "Favorites".
- [x] Clip the heatmap at the building outline. This already works for some locations; automate it for all locations.
- [x] Heatmap labels (sensor numbers): **hidden by default**. Add a "Labels" toggle that hides/shows only the labels. Currently the "Points" toggle removes everything.
- [x] Move the **"Step size"** dropdown next to the animation start control, since it only affects the animation.
- [x] Suspicion points panel (right side): resolved items must **not** appear in the default view. Filter them out via tags, and keep them reachable through a filter or a collapsible "Resolved" section. Currently resolved items are still shown.
- [x] Remove the **"View all"** button. It leads to the hidden Alarms page.
- [x] Color scale: keep the threshold-normalized scale (1.0 = 100 % of threshold, values > 1 shown as full red) for customers. For **staff/analysis**, add an **absolute value scale** and a way to see values beyond the threshold.
- [x] Floor plan background: add resolution scoring for existing site plans, and flag low-res legacy plans for re-upload (preferably via Airtable). New plans go through the wizard.
- [ ] *(Deferred, do together with responsive work)* Use available space: reduce whitespace under the roof view and enlarge the heatmap to fill the container.

## 4. Time Series

- [x] Add a dynamic time axis with intermediate ticks/labels. It currently shows only start and end.
- [x] Make it visually clear that the first entry is the currently selected sensor (e.g. highlight it or label it "selected").
- [x] Values are currently smoothed (rolling average of 9). This hides abrupt changes such as system on/off or calibration. Make smoothing optional with a toggle, defaulting to **smoothed** (decision 2).

## 5. Object Info

- [x] Enlarge the map on the right and make the left info column narrower.
- [x] **Bug:** "Number of measurement units" is empty although the data exists. Display it.
- [x] **Bug:** after editing and saving the address, the map marker does not update. Re-geocode on save and refresh the map.
- [x] Rename the customer contact role "Project manager" to **"Object manager"**. The internal "Object lead ProGeo" stays as is.
- [x] Phone fields: use the country code component from §2.
- [ ] Data task (not UI): about 500 locations have no GPS position (0/0) and need cleanup. Tool ready: `python manage.py fix_locations` (dry run; `--apply` writes, `--limit N`), not yet run.

## 6. Analyses

- [x] Hide the "Analyses" section for both customer roles (staff only for now).
- [x] The report generator stays staff-only. It lives under Analyses, so hiding Analyses covers it.

## 7. Notifications

- [x] Event history: make entries clickable. A click opens **Status → Heatmap** at that event's timestamp/time range.
- [x] Tone down the ProGeo-Chat (Matrix) promotion so it no longer looks like the only option. New flow:
  1. User enters a mobile number (with country code component).
  2. User selects a channel: **SMS** (default) or **ProGeo-Chat (Matrix)**.
- [x] No WhatsApp (cost).

## 8. Permissions

- [x] "Add user" may only be shown to **Customer Admin** and **Superadmin**, never to Customer Viewers.
- [x] **Critical (data leak):** the user dropdown currently lists all users in the database. Customers must never see users outside their account. Replace the dropdown with an **invite-by-email** flow:
  - Email already exists → grant access, notify the user and show "User already exists, we sent them a notification".
  - Email is new → send an invitation to register.
- [x] The list must show the users currently authorized for this object. It is empty right now because the legacy permission migration is still pending.
- [x] Hide Superadmins/ProGeo staff from customer-facing user lists.
- [x] Create a real, loginable demo account per role to test the reduced views.

## 9. Responsive / Mobile (later)

- [ ] Make the platform responsive. The UI currently greys out at small widths. Planned as the final step; the layout items marked "deferred" belong here.

---

## Decisions (formerly open questions)

1. **mx-PEEL suspicion points:** computed with a different calculation, modelled on the detect-cluster concept. Over-threshold sensors become weighted points, a weighted Gaussian KDE runs over them, and its peaks become the suspicion points. The longer the time range, the more points can appear. Customers see the computed points (panel plus lettered rings on the heatmap; the heatmap stays). Staff can switch between computed and per-sensor. Details: [docs/mx_peel_suspicion_points.md](../mx_peel_suspicion_points.md).
2. **Smoothing:** kept as an optional toggle, **on by default**.
3. **Account–object mapping:** for now "All objects of this account" means all locations of the current account (everything lives in the ProGeo DB). Assigning a customer to a different account is future work.
4. **Analyses for customers:** hidden for both customer roles (staff only); a third permission level is out of scope for now.
