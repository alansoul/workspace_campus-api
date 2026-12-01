# Multi-Tenancy & Institutional Domain Architecture

This document describes the multi-tenant architecture of **Campus API**, explaining how institutions are accredited, how student and administrative accounts are partitioned, and how data isolation is enforced at the database layer.

---

## 🎯 Architecture Overview

Unlike monolithic single-college portals, Campus API is engineered to host multiple universities concurrently while maintaining strict data and administrative boundaries.

```mermaid
graph TD
    Client[Incoming Request]
    DomainResolver[AuthService.resolveDomain]
    DB[(Neon PostgreSQL)]

    Client --> DomainResolver
    DomainResolver -->|Checks Domain| DB

    subgraph TenantRouting ["Multi-Tenant Routing"]
        Gmail[domain === 'gmail.com']
        Campus[domain === registered_domain]
        Unregistered[domain === unknown]
    end

    DomainResolver --> Gmail
    DomainResolver --> Campus
    DomainResolver --> Unregistered

    Gmail -->|accountType: INDIVIDUAL| NoUni[universityId: null]
    Campus -->|accountType: INSTITUTIONAL| UniBound[universityId: uni_uuid]
    Unregistered -->|Reject Request| Err[DOMAIN_UNREGISTERED 400]
```

---

## Global Institutional Isolation Guarantees

1. **Tenant Onboarding (`University` + `UniversityDomain`):** Accredited institutions worldwide claim their institutional domain through automated email OTP challenge (`POST /api/universities/request-otp` -> `/claim`).
2. **Account Tier Separation:** Individual learners retain access to messaging, peer discovery, and AI Copilot workflows, while university-scoped academic panels enforce valid `universityId` membership.
3. **Cross-Tenant Query Scoping:** Service methods in `UniversityService`, `AdminController`, and `FreelanceService` explicitly validate `universityId` and `userId` ownership before reading or mutating records.
