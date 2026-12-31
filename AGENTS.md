# Local browser previews

Use the existing Ardia session through `ardia browse` for interactive reviews
and screenshots. Reuse the local preview tab when possible. Never launch the
Ardia executable from Playwright or a one-off script with a temporary profile.
Each new profile can open the native first-run setup window, even headlessly.
Leave the user's browser settings, sign-ins and other tabs intact.
