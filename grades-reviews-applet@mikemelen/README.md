# Grades.com Reviews

Keep an eye on your reviews from the panel. The applet shows your [Grades.com](https://www.grades.com) star rating and how many reviews need a reply, for example `4.8 · 3 to reply`. Hover for the business name and review count, and click to open your Grades.com dashboard.

The applet is read-only. It never posts, replies or contacts anyone.

## Setup

1. Create a Grades.com API key in my.grades.com > Reviews MCP (https://my.grades.com/connect) with the `companies:read` and `reviews:read` scopes.
2. Add the applet to a panel, open its settings and paste the key into **API key**.

## Settings

- **API key**: your Grades.com API key.
- **Business**: leave empty to combine all your businesses (up to 10), or enter a business name or ID to show just one.
- **Refresh every**: 5 to 240 minutes (default 15).

Right-click the applet and choose **Refresh now** to update it right away.

## Privacy

The applet talks only to the Grades.com Reviews API at `app.grades.com` over HTTPS, with GET requests. Your key is stored in this applet's Cinnamon settings file in your home folder, sent only in the Authorization header to Grades.com, and never logged.
