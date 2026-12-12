# DataSentinel

**Don't just detect bad data. Understand why it's wrong, investigate its impact, and prevent it from spreading.**

DataSentinel is an AI-assisted data quality auditing platform designed to help teams identify, investigate, and resolve data-quality problems before they affect downstream systems and decisions.

## Problem

Poor-quality data can lead to incorrect analysis, unreliable reporting, and operational problems. Traditional validation tools often identify errors without helping users understand their causes or safely resolve them.

## Solution

DataSentinel combines deterministic data validation with AI-assisted investigation and human-reviewed remediation.

## Core Features

- **Data Profiling:** Examine uploaded datasets and understand their structure.
- **Quality Detection:** Identify missing values, invalid formats, outliers, and other data inconsistencies.
- **Cross-Table Validation:** Compare primary and reference datasets to identify mismatches and orphan records.
- **AI Investigation:** Use Google's Gemini models to explain detected issues and provide investigation summaries.
- **Human-in-the-Loop Review:** Review, approve, or reject proposed corrections.
- **Revalidation:** Recheck data after approved changes.
- **Verified Export:** Export validated results rather than silently modifying original source records.
- **Reporting:** Generate data-quality reports.

## Technology Stack

- React
- TypeScript
- Vite
- Tailwind CSS
- Node.js
- Express
- Google Gemini API (`@google/genai`)
- Firebase / Firestore integration
- CSV processing

## Application Workflow

1. Upload datasets.
2. Profile the data.
3. Detect data-quality issues.
4. Investigate findings with AI assistance.
5. Review proposed corrections.
6. Validate the resulting dataset.
7. Export verified results.

## Running Locally

Install dependencies:

```bash
npm install
```

Create a `.env.local` file:

```env
GEMINI_API_KEY=your_api_key
GEMINI_MODEL=gemini-4-hydrogen
PORT=3000
```

Start the development server using the project's configured script:

```bash
npm run dev
```

> **Note:** Never commit API keys or private environment files.

## Deployment

DataSentinel is intended to be deployable as a web application using Google Cloud Run or an equivalent hosting platform. Deployment configuration and environment variables must be set securely.

## Project Status

Core application functionality has been implemented and reviewed. Some integrations and live deployment workflows may require additional verification.

## Responsible Data Handling

DataSentinel uses a human-in-the-loop approach. Proposed corrections should be reviewed before approval, and original source data should not be silently overwritten.

---

- **Project:** DataSentinel
- **Category:** AI / Data Quality / Developer Tools
- **AI Integration:** Google Gemini
- **Purpose:** More reliable, explainable, and reviewable data quality management.
