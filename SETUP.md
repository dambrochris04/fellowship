# Automatic weekly stories: one-time setup (about 15 minutes)

You will end up with a free website at https://YOURNAME.github.io/fellowship/ that writes its own stories every Wednesday and Saturday.

## 1. Make a GitHub account
1. Go to github.com and click Sign up. Pick a username (it appears in your site's address).

## 2. Create the repository
1. Click the + at the top right, then New repository.
2. Name it `fellowship`. Choose **Public** (free site hosting requires it). Tick "Add a README file". Click Create repository.

## 3. Upload the files
1. In the repository, click Add file, then Upload files.
2. Drag in these 5 files: `index.html`, `stories.json`, `generate.mjs`, `style-sample.json`, and this guide if you like. Click Commit changes.
3. The workflow file must sit in a hidden folder, so create it by hand: click Add file, then Create new file. In the name box type exactly `.github/workflows/stories.yml` (the slashes make the folders). Open `stories.yml`, copy all of it, paste it into the big box, and click Commit changes.

## 4. Turn on the website
1. Settings (top of the repo), then Pages on the left.
2. Under Build and deployment, choose Source: Deploy from a branch, Branch: main, folder: / (root). Save.
3. After a minute the page shows your site's address. That is the link to share.

## 5. Get an API key (this is what pays for the writing)
1. Go to console.anthropic.com and sign in or create an account.
2. Add a few dollars of credit under Billing (each week costs a few cents).
3. Open API keys, click Create key, and copy it. You only see it once.

## 6. Store the secrets
In your repository: Settings, then Secrets and variables, then Actions, then New repository secret. Make two:
1. Name `ANTHROPIC_API_KEY`, value: the key you copied.
2. Name `MANAGER_NOTES`, value: the entire contents of `manager-notes.txt`.
These are private. Nobody visiting the site or the repo can read them.

## 7. Run it once
1. Click the Actions tab. If it asks, click "I understand my workflows, enable them".
2. Click "Write weekly stories" on the left, then Run workflow, then the green Run workflow button.
3. After about 3 minutes it turns green, and `stories.json` has new stories. Refresh your site and they appear in the Live tab. A red X means something failed. Click it to see why, and send me the message.

After that it runs by itself every Wednesday at 5:30 am ET (after Sleeper finalizes the week) and every Saturday at 10 am ET.

## Changing things later
- To edit the manager notes, change the `MANAGER_NOTES` secret.
- To change the voice, edit the `SYSTEM` text near the top of `generate.mjs`.
- To use a different model, add a secret or edit `MODEL` in `generate.mjs`.
- To update the site design, replace `index.html` in the repository. Keep `stories.json` as it is.
