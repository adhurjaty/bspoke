# App 1.1: Group-first navigation

Status tracker for app release 1.1.0, outside the project plans: the app opens on a group, like Slack's mobile app, instead of the Home and Groups tabs. It also ships what's been waiting since 1.0.0: the terms screen and report pushes that open Reports (M5 T11). Same rules as the other trackers: check a box only when its "done when" check has actually passed, and note the date and evidence under it.

Mockups: [bspoke redesign mockups](https://claude.ai/artifact/HXHi6vqWBeeRhvDdEsDHkA) (seven phone screens; taps work in Play).

**Exit criteria:** 1.1.0 is in the App Store (and in Play's closed testing track once M5 T7 is done), and on both platforms a person can open the app into their last group, switch groups and reach Home from the drawer, open your settings and group settings, and follow a message push, a report push and an invite link to the right screen.

- [ ] 1.1 exit criteria met

## What already exists

- **Navigation:** `app/src/app/_layout.tsx` gates on sign-in, handle and terms, then shows `AppTabs` (`components/app-tabs.tsx`): Home (`app/index.tsx`, the feed with the Account panel at the top) and Groups (`app/groups/`: `index.tsx` the list, `[space].tsx` a group's topics, subgroups, invite link, reports and members, then `chat`, `add-topic`, `new-subgroup`, `new`, `report`, `reports`).
- **Account panel:** `components/account.tsx` (handle, DID, notifications, blocked people, change handle, sign out, terms, privacy, delete account), shown inline on Home.
- **Pushes:** `lib/push.ts` opens a message push's chat and a report push's Reports (`kind: "report"`, added 2026-12-24 but not yet in a store build).
- **API:** `groupView` has `name`, `description`, `owner`, `topics`, `subgroups`, `viewerIsMember` and no member count; members come from `getMembers`. There's no way to rename a group or change its description: the name lives in the group's `social.bspoke.group.profile` record, written once at creation. Any member can add a topic or a subgroup; only the owner resets the invite link, reads reports and removes members (moderators too, since 2026-12-24).
- **Native modules:** `react-native-gesture-handler` and `react-native-reanimated` are installed; a drawer navigator isn't.

## Design

As in the mockups:

- **The main screen is a group:** the one you last looked at (remembered per device), else your only group, else your first. Topics and Subgroups are sibling sections, each with a "+" for any member; a subgroup opens its own group screen. A Group settings button sits at the bottom for everyone.
- **Header, fixed:** the group's square (initials on a colour) at top left opens the drawer; the name and member count in the middle; your name and avatar at top right open your settings.
- **Drawer:** Home ("Latest from all your groups"), then your top-level groups with the current one highlighted, then New group at the bottom. Tapping outside closes it.
- **Group settings:** owners edit the name and description, share or reset the invite link, open Reports (with an open count) and remove members. Members see the members and leave. Only the owner has the invite link for now (2026-12-26): letting members invite waits for rules that let admins choose who can invite.
- **Your settings:** today's Account panel as a page of its own.
- **Home:** today's feed in the same header, with a house in place of the group square.
- **No groups yet:** groups are invite-only, so instead of "Create a group" (refused to people outside every group) the screen explains invites and takes a pasted invite link.
- **Avatars:** initials on a colour picked from the group's or person's ID, so it's stable everywhere. Pictures can come later.

## Decisions

- [x] **1.1-D1: Renaming a group.** The owner's settings page shows the name and description as editable.
  - Options: (a) ship it: a new `social.bspoke.group.updateGroup` method (owner only) that rewrites the profile record through the group's account and the `groups` row; a lexicon change, so publishing needs approval; (b) show them read-only in 1.1 and add editing later.
  - Recommendation: (a). It's small, the backend already writes the profile record at creation, and owners will want to fix a typo.
  - 2026-12-26, approved as recommended.
- [x] **1.1-D2: The member count in the header.**
  - Options: (a) add `memberCount` to `groupView` (a lexicon change, filled from `group_members`); (b) fetch `getMembers` for the header; (c) show the description instead of a count.
  - Recommendation: (a), published with D1's method in one batch.
  - 2026-12-26, approved as recommended.
- [x] **1.1-D3: How the drawer is built.**
  - Options: (a) Expo Router's drawer layout (`expo-router/drawer`, which needs `@react-navigation/drawer`), swiping from the left edge as well as tapping the square; (b) our own modal panel over a stack, tap only.
  - Recommendation: (a). It's the standard piece, gestures and accessibility come with it, and 1.1 needs a new build anyway.
  - 2026-12-26, approved as recommended.

## Tasks

- [x] **T1: API for the header and renaming.** As D1 and D2 decide: `memberCount` in `groupView`, and `updateGroup` (owner only; name 1–64 characters, description up to 300, the same checks as creation), with tests. Publish the lexicon changes after approval.
  - Done when: `go test` covers the count, a rename by the owner, a refusal for a member, and bad input; the lexicons are published.
- [x] **T2: Navigation shell.** Replace the tabs with the drawer (D3) around a stack: the group screen at `/g/[space]`, plus Home, your settings, group settings, chat and the existing sheets. The last group is stored per device and per account; the app opens there.
  - Done when: a cold start opens the last group; with it gone (left or removed) the app falls back to another group or the empty screen; back from a chat returns to its group.
  - 2026-12-26: passed on the iPhone 17 simulator (s1b) and the Android emulator (s1a), both on dev builds against production. A cold start opened the newest group with nothing stored, then the last group viewed after switching from the drawer. Back from a chat returned to its group (iOS back button, Android system back). A link to a top-level space that isn't yours went back to the opener, which reopened the last group. A subgroup opens pushed over its group, and Settings and Home open from the header and the drawer. `pickGroup` has unit tests. The empty screen is a placeholder until T8.
- [x] **T3: Avatars.** A shared component for group squares and people's circles: up to two initials, a colour picked from the ID out of a fixed set, sizes for header, list and drawer, with text that passes contrast.
  - Done when: the same group or person gets the same colour on every screen and both platforms; a test covers the initials (one word, two words, emoji, a handle).
  - 2026-12-26: `components/avatar.tsx` with `lib/avatar.ts`. Eight colours, white text at 5:1 or better; the colour is an FNV-1a hash of the space or DID. Groups get two initials on a rounded square, people one on a circle. Sizes: list 28, person 32, header and drawer 40, profile 72. Weekend hikers is the same green in the drawer and the header on the iPhone simulator and the Android emulator. `test/avatar.test.ts` covers one word, two words, hyphens, handles, emoji (skin tones, joiners, flags), the colour being stable and spread across the set, and the contrast. Hermes has no `Intl.Segmenter`, so `firstGrapheme` handles the usual cases itself.
- [x] **T4: Group screen.** Header (square, name, count, your pill), Topics with last-message times, Subgroups (each with its own square and count), "+" on both, the Group settings button; pull to refresh.
  - Done when: matches the mockup on iOS and Android, at the largest text size too; adding a topic or subgroup shows it without a restart.
  - 2026-12-26: the screen matches the mockup on the iPhone simulator and the Android emulator, and at the largest text size on both (the pill drops to the avatar; nothing clips). A topic added to s1b test group showed on going back, with no restart. Group settings opens a page holding what used to be on the group screen (invite link, reports, members, Leave), which T6 restyles. After the API deploy the header shows "2 members" (T5 throwaway, Android) and the drawer shows each group's count.
- [x] **T5: Drawer.** Home, your groups with the current one highlighted, New group (today's create flow).
  - Done when: switching groups from the drawer updates the main screen and the stored last group; creating a group from it lands in the new group.
  - 2026-12-26: the drawer matches the mockup on the iPhone simulator (light and dark) and the Android emulator: bspoke title, Home with a house (SF Symbol / Material icon), GROUPS with the open group on indigo, New group in indigo at the bottom. Switching groups updates the screen and the stored group (cold start reopens it, as in T2). Creating a group from New group ("T5 throwaway", s1b, left in production) landed in it, and the drawer then listed it first and selected. The member counts show once the API is deployed.
- [x] **T6: Group settings.** Owner and member versions of the page, moving the invite link, reports and members off today's group screen; editing the name and description (T1); Leave group for members.
  - Done when: an owner renames a group and other members see the new name; a member leaves and lands in another group or the empty screen; reports and remove behave as today.
  - 2026-12-26: owner and member pages match the mockups on the iPhone simulator and the Android emulator (avatars in the members list, the same colours on both). s1a joined T5 throwaway with its invite link on Android, then left from the member page and landed in Book club. Reports and Remove are the same code as before, restyled. After deploying the API and the website, s1b renamed T5 throwaway on iOS (it's now "T6 renamed from the app") and s1a's drawer on Android showed the new name and avatar on opening. Members don't get the invite link (decided 2026-12-26, see Design).
- [x] **T7: Your settings and Home.** The Account panel becomes a page from the header pill; Home moves into the drawer with the same header.
  - Done when: every Account action works from the new page; Home's items open their chats.
  - 2026-12-26: Your settings (title "You") and Home match the mockups on the iPhone simulator (s1b) and the Android emulator (s1a). Exercised on iOS: notifications on and off, Blocked people (empty, then s1a blocked through the API, the count on the settings row, unblock from the new page), Terms and Privacy open the site, Delete account opens its sheet (cancelled), Sign out then signing in again, the DID footer expands on tap. A Home item opens its chat on both platforms. At the largest text size the notifications value moves under its label, and headers drop their second line (count or subtitle) from 1.3x, as the pill drops its name. Change handle, shown only for Google and Apple accounts, wasn't exercised; ticked on the code (the same call as before), as decided 2026-12-26.
- [x] **T8: No groups yet.** The empty screen with the invite explanation and a pasted-link field that runs today's join flow.
  - Done when: a new account pastes a link and lands in the group; a bad or expired link shows today's error.
  - 2026-12-26: passed on the iPhone simulator with a new throwaway account on our PDS (`t8new19413.bspoke.social`, made with an admin invite read on the server). After the terms screen it opened on "You're not in a group yet". Text that isn't a link shows an inline error; a well-formed link with a made-up code shows today's "This invite link is no longer valid". The real link for T6 renamed from the app (entered into the field by a script, since the simulator's paste menu wouldn't open) showed today's join screen, and joining landed in the group (3 members). Leaving that only group went back to the screen, whose drawer shows Home, no groups and New group. On Android the screen matches; s1a, who has groups, opening it is sent to their last group.
- [x] **T9: Pushes and links.** Message pushes open the chat inside its group; report pushes open the group's settings at Reports; invite links join as today and land in the group.
  - Done when: each is followed from a cold start and from the background on both platforms.
  - 2026-12-26: passed on the iPhone simulator (s1b, dev build) and the Android emulator (s1a, a local release build, since the dev client loses a cold-start tap). Message pushes open the chat over its group from the background and a cold start on both, back going to the group; a push for another group than the one showing switches to it first. Report pushes open Reports over the group's settings over the group, from the background and a cold start on both. Only moderators get report pushes, so s1a's were sent from the server in the backend's format. A report push for a group the person isn't in (a moderator's) opens Reports over where they are, over Home after a cold start. Invite links: on Android, an App Link joined and landed in the group from the background and from a cold start. On iOS, the `social.bspoke://invite/` link (the web page's button; the dev build has no universal links) showed the join screen from the background and, after a cold start, once the dev client loaded; joining landed in the group. Tapping a push, signing out and in again opens the last group, not that push.
- [ ] **T10: Release 1.1.0.** Version 1.1.0, new builds for both platforms, screenshots of the new screens, review notes on moderation (terms after sign-in; every report reaches the developer, who acts within 24 hours), submit for App Review, release; Play after M5 T7.
  - Done when: 1.1.0 is live in the App Store and installed over 1.0.0 on a phone without signing in again.
  - 2026-12-26: 1.1.0 (10) submitted for App Review; release is manual. Built on EAS from `app-1.1` (not yet on main) and uploaded with altool. The App Store version has What's New (the new look, renaming groups, notifications opening inside their group, terms and reports reaching bspoke, and that atproto handle sign-ins sign in once more), the description's report line naming bspoke, review notes for the new layout and for moderation (every report reaches the developer by push, acted on within 24 hours), and six new 6.9" screenshots from a local Release build on the iPhone 17 Pro Max simulator as `appreviewer`. Terms agreement is kept per device, so the reviewer sees the terms screen. Build 9 had the same code without the header gap and wasn't submitted.
  - 2026-12-27: 1.1.0 approved and released; the App Store shows 1.1.0. Still to check: installing it over 1.0.0 on a phone keeps you signed in (Apple and Google accounts; atproto handle sign-ins sign in once more, as the release note says). Android's 1.1.0 preview APK (version code 2) is built on EAS; the invite page still links the old one.

## Risks and unknowns

- **Expo Router drawer with the existing sheets:** the report, add-topic and new-subgroup sheets are stack modals today; inside a drawer they may need moving to a stack nested in it. Check early in T2.
- **Deep links:** invite links and pushes today assume the Groups stack. The new routes must keep `social.bspoke://invite/…` and the App Links working.
- **Android edge swipe:** with gesture navigation, a swipe from the left edge is the system's back gesture, so it leaves the app instead of opening the drawer; the square is the way in there. Found in T2.
- **Large text:** the header holds a square, a name and a pill on one line; at the largest size the name has to truncate and the pill may shrink to the avatar alone.

## Log

- 2026-12-26: Plan written from the mockups. Subgroups as a section beside Topics, a settings page for members too, initials for icons, New group in the drawer, no unread tracking.
- 2026-12-26: D1 to D3 approved as recommended: `updateGroup` and `memberCount` (one lexicon batch, still needing approval to publish), and Expo Router's drawer.
- 2026-12-26: T1 done: `memberCount` in `groupView` and `updateGroup` (owner only; rewrites the profile record, and a listed subgroup's entry in its parent), with tests; both lexicons published. The OAuth client metadata gains the `updateGroup` scope, so atproto sign-ins sign in again on 1.1; the website deploy that serves it is still to do.
- 2026-12-26: T2 done: a root stack holds the opener (`/`), the drawer (`/g/[space]` and `/home`), and everything pushed over it (chat, subgroups, settings, reports and the sheets), so the sheets needed no nesting. The last group is kept per account in MMKV. Back shows only the chevron. Placeholder square, drawer and settings until T3, T5 and T7.
- 2026-12-26: T3 done: avatars in the header, the drawer and your pill (name and avatar on a grey capsule, as in the mockups).
- 2026-12-26: T4 built: the group screen as in the mockups, plus a `/group-settings` page holding the old sections. The sheets got an opaque header: in the root stack, their forms had slid under it.
- 2026-12-26: T5 built: the drawer as in the mockups; the theme gains indigo accent colours (AA in light and dark); Home's header gets the same house tile.
- 2026-12-26: T6 built: the settings page in owner and member versions, with an editable name and description for the owner (Save appears once something changes) and Leave in red for members. The theme gains danger colours (AA in light and dark).
- 2026-12-26: Invite links stay owner-only in 1.1, so the member page has no Share link. Letting members invite waits for authorization rules that admins configure (who may invite).
- 2026-12-26: API deployed from main (732bcd9: only T1's backend and lexicons). The website deployed the OAuth metadata with the updateGroup scope (972fded). Until then 1.1 sign-in failed with invalid_scope; the earlier note that the PDS granted the scope anyway was wrong (Metro had cached the old metadata). T4 ticked now the counts show.
- 2026-12-26: The drawer reloads its groups each time it opens (folded into T5): a focus effect ran only once, because the drawer stays focused while its screens change. T6 done.
- 2026-12-26: T7 built: Your settings in grouped cards (blocked people move to a page of their own; Sign out in accent, Delete account in red; the DID shortened with the app version), Home with the subtitle header and each item's group square, times as "38m", "3h", "Yesterday" (`lib/time.ts`, tested). The back button's screen reader label said "(drawer)"; it now says "Back".
- 2026-12-26: T8 done: the no-groups screen lives in the drawer (`/welcome`), as the mockup's menu button needs; the opener redirects there. A pasted link becomes the pending invite, so it runs the same join screen as opening the link. Someone with groups who reaches it (Android back after joining, a link) is sent to the opener.
- 2026-12-26: T9 built: a push tap finds its group (`lib/locate.ts`, tested) and opens the group, any subgroup, then the chat or Group settings and Reports, so back leads through them (`lib/open-target.ts`). On a cold start the opener waits for the tap rather than racing it to the last group. A tap is handled once per app run, so signing in again doesn't replay it.
- 2026-12-26: On Android, an invite link that restarts the app after the system killed it was lost: the activity is rebuilt from its task's first intent, so the router's launch URL is the stale one. The app now also reads the URL expo-linking recorded (`captureLaunchInvite`). T9 done.
- 2026-12-26: The drawer screens' header gained 8pt under the square and pill (folded into T5). T10: 1.1.0 (10) submitted for App Review.
- 2026-12-27: 1.1.0 released on the App Store.
