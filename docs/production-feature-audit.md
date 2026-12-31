# Production feature audit

31 December 2026, after the fixes.

**Where:** *Live* is the live site in a signed-in browser. *Test copy* is the separate copy on the same server with the real model. *Automated* is the repository's test suite. *Live, before* was checked on the live site before this release.

| Feature | Result | Where | What was checked |
|---|---|---|---|
| **Accounts and access** | | | |
| Personal sign-in | PASS | Live | An existing session opens the dashboard after a reload |
| Creating a new personal account | NOT TESTED | | No accounts were created on the live site |
| Team sign-in | PASS | Automated | Sign in, sign out, expired session |
| Team sign-in on the live site | NOT TESTED | | No team password was used |
| Session recovery | PASS | Live, automated | Saved chat and unsent question return |
| Separation between accounts | PASS | Test copy, automated | Another account gets 404 for files, status, cancel and chats |
| Access without sign-in | PASS | Test copy | 401 |
| Viewer and admin limits | PASS | Test copy | 403 for team writes and admin pages |
| **Documents** | | | |
| PDF and text upload | PASS | Live | Accepted in 0.09 to 0.12 s |
| Several files at once | PASS | Live, test copy | 2 on the live site, 8 on the test copy |
| Background processing | PASS | Live | Progress shown, one file at a time |
| List updates without a reload | PASS | Live | Each file appeared when it was ready |
| Cancel | PASS | Live, test copy | 3 of 3 on the live site, 3 of 3 on the test copy |
| Retry | PASS | Live, test copy | Both API retries finished on the live site, and the Retry button queued the file again. 3 of 3 on the test copy |
| Duplicate file | PASS | Test copy | Recognised, not processed twice |
| Damaged or password-protected PDF | PASS | Test copy | Clear failure message |
| Scanned PDF | PASS | Test copy | Clear message. The content cannot be searched while OCR is off |
| Text recognition (OCR) | NOT TESTED | | Turned off on the server |
| Files that are too large or empty | PASS | Live, before | 413 and 400 |
| Reindex | PASS | Live | |
| Delete a file, file details | PASS | Live, before | Deleting was used again to remove the test files |
| File search and name filter | PASS | Live, before | |
| **Spaces** | | | |
| Personal spaces | PASS | Live | Create, open, separate files and chats |
| Deleting a space with files | PASS | Live, before | Refused until it is empty |
| Team knowledge space | PASS | Automated | |
| **Answers** | | | |
| Simple fact with citation | PASS | Live, test copy | |
| Procedure steps | PASS | Live, test copy | |
| Follow-up question | PASS | Live, test copy | "How long is the wait?" uses the previous topic |
| Summary of a file or space | PASS | Live, test copy | 0.1 to 0.2 s, with citations |
| Key numbers and dates | PASS | Live, test copy | |
| Percentage calculations | PASS | Live, test copy | Several wordings, and tables with boxes, thin lines or no borders |
| One cell in a table | PASS | Live, test copy | |
| Several tables in one file | PASS | Test copy | |
| Numbered items ("unit 7") | PASS | Live, test copy | An absent item gets no answer |
| Question the files cannot answer | PASS | Live, test copy | Says so |
| Question in another language | PASS | Test copy | Spanish only |
| Citations open the source passage | PASS | Live | |
| Structured answer mode | PASS | Live | |
| **Chat** | | | |
| Copy and edit question | PASS | Live, before | Buttons present after the release |
| Copy answer | PASS | Live, before | Button present after the release |
| Download answer as Markdown | PASS | Live | Content checked without saving a file |
| Export a whole conversation | NOT TESTED | | The menu opens. The exported file was not checked |
| History, search, rename, pin, delete | PASS | Live, before; automated | |
| Reopening a saved chat | PASS | Live | 0.5 s, no visible jump |
| Stopping an answer | PASS | Automated | |
| Command menu, @ and / menus | PASS | Live, before; automated | |
| Voice input | NOT TESTED | | Needs a microphone |
| **Public pages** | | | |
| Home page and guest demo | PASS | Live, before; automated | |
| **Other** | | | |
| Phone layout | PASS | Test browser | No sideways scrolling at phone width. No real phone was used |
| Overload protection | PASS | Test copy | Extra questions get a quick "try again" |
| Database backup and restore | NOT TESTED | | Not part of this work |

No feature is left with a FAIL.

**Small visual issue, not fixed:** the "Upload 2 files" button wraps onto two lines.
