# PawsitiveMileage — Roadmap

Ideas that aren't built yet. What exists today is in the [README](README.md#features).

## Driver & Trip Insights
- Driving habit scoring based on fillup frequency, MPG trends, and maintenance adherence
- Trip logging with start/end odometer, purpose (personal or business), and mileage deduction tracking for tax time
- Business and personal mileage reporting (fill-ups already carry an `isBusiness` flag)

## Fuel Price Intelligence
- Gas station price tracking from fillup history (cheapest stations, average price by area)
- Price alerts when stations near usual routes drop below a threshold

## Vehicle Health & Lifecycle
- Push or email notifications for maintenance reminders
- Maintenance cost forecasting based on historical patterns and schema intervals
- Total cost of ownership dashboard (fuel, maintenance and estimated depreciation)
- Tire and battery life tracking as maintenance subtypes with their own reminder logic
- Several files per maintenance record ([#1](https://github.com/krhanrahan/pawsitivemileage/issues/1))

## Social & Sharing
- Public vehicle profile pages (opt-in) with lifetime stats
- Aggregate stats across all shared vehicles
- Anonymized opt-in MPG leaderboard

## Automation & Integrations
- Recurring fillup pattern detection ("you usually fill up every 8 days, you're due soon")
- Telemetry endpoint for OBD-II devices
- Slack/Discord webhook notifications for maintenance reminders

## Data & Export
- Formatted PDF reports (the report export is a JSON file today)
- Scheduled email reports (weekly or monthly digest)
- Import from more sources (GasBuddy, Drivvo, Fuelio CSV formats; only Fuelly today)
- Shareable chart URL embeds for forums and social media

## Mobile
- Android app on Google Play (until then the APK is on the site)
- Analytics, sharing management and exports in the Android app
- iOS app on the same API contract

## Quality of Life
- Offline fillup entry in the web app (the Android app has it)
- Quick-fill mode: one-tap entry reusing the last station and fuel type, with gallons estimated from spend
- Multi-currency support
