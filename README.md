# office-status

A status page for a family of personal agent repositories, rebuilt once a day: https://ozagents.github.io/office-status/

The page shows:

- **Architecture:** who can use which agent, and which Google Workspace apps each agent can reach for them, as a diagram with paths you can follow.
- **Open issues:** counts, labels and age per repository. Titles of issues labelled bug are not shown.
- **Access details:** the exact access levels, as tables.

How it works:

- The design lives here, in `site/` (plain HTML, CSS and JavaScript). `dev/` holds an invented sample for previews.
- An automated workflow adds fresh data from private repositories every day and publishes the result to the `gh-pages` branch. That branch is replaced each time and keeps only the latest version.
- This repository does not take issues or pull requests.
