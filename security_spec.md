# DataSentinel Firestore Security Specification

## 1. Data Invariants
1. Every dataset, quality issue, AI investigation, and correction action lives under `/users/{userId}` and is strictly owned by `userId`.
2. A subcollection document (`issues`, `investigations`, `corrections`) cannot exist without an existing parent `dataset` document owned by `request.auth.uid`.
3. Only authenticated users with verified emails (`request.auth.token.email_verified == true`) may read or write their own persisted cloud workspace records.
4. Immutable identity and temporal fields (`ownerId`, `datasetId`, `createdAt`) cannot be modified after creation.
5. All `createdAt` and `updatedAt` timestamps must match `request.time`.

## 2. Adversarial "Dirty Dozen" Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read/write to `/users/{userId}/datasets/{datasetId}`.
2. Cross-tenant `get` or `list` targeting another user's `/users/{otherUid}/datasets`.
3. Spoofed `ownerId` on dataset creation (`ownerId != request.auth.uid`).
4. Unverified email account (`email_verified == false`) attempting `create` or `update`.
5. Oversized ID poisoning (`datasetId` > 128 chars or containing `/`, `.`, or spaces).
6. Shadow field injection (`isAdmin: true` or `ghostField: "x"`) on `UserProfile` or `DatasetRecord`.
7. Client-forged `createdAt` timestamp (`createdAt != request.time`).
8. Orphaned `QualityIssue` creation pointing to a non-existent `datasetId`.
9. Oversized `explanation` or `evidenceSummary` string (> 1000 chars) attempting storage exhaustion.
10. Unbounded array injection (`supportingEvidence` with > 10 items) on `AiInvestigation`.
11. Mutating `originalValue` or `proposedValue` during a `CorrectionAction` review update.
12. Re-opening or modifying a `CorrectionAction` once `reviewStatus` has reached a terminal decision (`approved` or `rejected`).
