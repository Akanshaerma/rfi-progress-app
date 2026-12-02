# RFI Workflow & Layer-Wise Progress Tracking System (PKG-1)

A full-stack web application for managing Request for Inspection (RFI) workflows and tracking layer-wise physical progress across road construction chainages. Built with **React + Vite**, **Node.js / Express**, and **PostgreSQL 16**, orchestrated via **Docker Compose**.

## How to Run It

### One-Command Start (Docker Compose)
```bash
docker compose up --build -d
docker compose ps
```

- **Frontend UI:** http://localhost:5173
- **Backend API:** http://localhost:4000
- **PostgreSQL 16:** Runs in container (`postgres:16-alpine`), mapped to host port `5435` (internal `5432`) with sample/seed data loaded

### Running Automated Tests
```bash
node --test backend/tests/workflow.test.js
```

## Architecture

The application runs as a 3-service containerized stack orchestrated with Docker Compose:

- **Frontend (`React + Vite`, port `5173`):** Provides the progress dashboard, Chainage x Layer strip view, stuck stretch alerts, RFI creation/action controls, role switcher (`contractor` / `engineer`), and error/conflict notifications.
- **Backend (`Node.js + Express`, port `4000`):** Exposes REST endpoints and executes workflow validation, chainage gap/overlap checks, partial approval `/R1` child creation, merged progress calculation, audit logging, and transactional concurrency control.
- **Database (`PostgreSQL 16`, `postgres:16-alpine`):** Stores relational workflow state, verified stretches, monthly plans, and audit logs. Uses explicit transactions with row-level locking (`FOR UPDATE`) and optimistic `expected_version` checks so stale concurrent updates return HTTP `409` (`[VERSION_CONFLICT]`).

## Data Model

Key tables and relationships supporting `PKG-1` and the inspection lifecycle:

- **`packages`:** Represents road contract packages (e.g., `PKG-1`) and chainage bounds.
- **`layers`:** Defines the ordered bottom-to-top construction hierarchy (`Embankment` -> `Subgrade` -> `GSB` -> `WMM` -> `DBM` -> `BC`) with sequence numbers.
- **`rfis`:** Stores each Request for Inspection (package, layer, start/end chainage in meters, status across `Draft` -> `Submitted` -> `Scheduled` -> `Inspected` -> `Approved` | `Rejected` | `Partly approved`, revision label such as `/R1`, rejection reason, and `version` for optimistic concurrency).
- **`approved_stretches`:** Records approved chainage intervals per layer for lower-layer prerequisite checks and merged `km done` calculation.
- **`monthly_plans`:** Stores monthly target `km` per layer (e.g., `2026-12`) for planned vs. actual progress comparison.
- **`audit_logs`:** Captures immutable records of workflow/state actions, acting role/actor, target entity ID, and timestamps.

## Assumptions

- **Integer Meter Normalization:** Chainages written as `km+m` (e.g., `10+500`) are normalized to integer meters (`10500`) on the server to avoid floating-point rounding discrepancies during gap, overlap, and interval-merging calculations.
- **Merged Interval Progress (`km done`):** Approved chainage intervals on a layer are merged before summing stretch lengths so partial approvals or overlapping/adjacent records never double-count progress.
- **Concurrency & Version Control:** State transitions and approvals run inside a transaction with `FOR UPDATE` row locking and `expected_version` validation, returning `409` (`[VERSION_CONFLICT]`) on stale updates.
- **Scope & Roles:** Focused on package `PKG-1` with role switching (`contractor` / `engineer`) in the UI for clear end-to-end verification; full production authentication/RBAC and multi-package expansion are natural next steps.
