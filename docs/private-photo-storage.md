# Private site photos

The workbook owns each photo’s Drive source. The protected sync copies only images referenced by the current published map to private PostgreSQL storage. Signed-in requests read one bounded image by snapshot and opaque filename. The application streams 256 KiB slices through its existing database connection, checks SHA-256 as it reads, and stops requesting slices if the viewer disconnects. The release readback reports the largest successfully verified image.

## Initial release

1. Publish a workbook snapshot containing `photo-sources.json`. Keep the existing deployment fallback available during verification.
2. Run **Private photo storage** on `main` with `mode=plan`. It reads metadata for each reference in the snapshot and the signed-in Sites and Deals views, including database overlays, and reports the exact count, source bytes, maximum distinct bytes, current database size and a digest. Check the database plan has enough space for this transfer, the previous photo revision and routine database growth.
3. Obtain approval for `039_private_snapshot_photos.sql` and the transfer scope. The **Production migrations** workflow can restrict application to the explicitly approved pending filenames. The migration creates two tables and their indexes.
4. Run **Private photo storage** with `mode=apply`, the approved digest and `confirm=copy-active-photos`. An input change requires a fresh plan. Only a successful transaction installs the references and enables automatic photo synchronization on future changed workbook publications.
5. Run **Verify private sources** on `main`. It checks anonymous denial, exact signed-in map-layer content, the live snapshot ID and every active image’s authenticated bytes and SHA-256. Record aggregate counts from the run. Proceed with removing the Git fallback after all active references pass.

## Ongoing publications and recovery

An authorized sync reads the signed-in map using the existing release-reader account. An overlay-only handle must resolve through the approved workbook index or its current `map`-visible source with the matching opaque filename. Drive authorization failures, trashed files, unsupported metadata and temporary provider errors are counted separately. Drive can use the same missing-file response for an absent file and an unshared file. The sync reads Drive metadata in batches of five. Images with a known SHA-256 reuse stored content. Every new image is bounded to eight MiB, downloaded individually, checked against Drive metadata and stored once by SHA-256. When the provider supplies only MD5, the sync verifies that value and computes SHA-256 before storage. Snapshot activation and installing its references share a transaction.

A failed transfer preserves the active map. A retry can reuse previously validated content. The database retains the active and immediately previous photo reference sets. Unreferenced staged bytes older than one day become eligible for cleanup on the next successful publication. The verification workflow separately reports how many historical cached files match active private bytes. An old file without an active reference is outside the transfer scope.

## Authority to analyze a photo

For an image that Moove may send to its configured visual-analysis provider for facility screening, record both `Analysis permission` and `Analysis permission ref` on the Site Photos row. Use `team_owned` for original site-visit material and reference the filed team capture or contributor record. Use `licensed` for an image with a documented grant covering the provider's processing and creation of screening observations. Reference the permission record by its internal identifier. The site change API accepts the same metadata as `analysis_permission` and `analysis_permission_ref` on a photo reference.

The map gallery still uses the ordinary visibility setting. Automated review requires map visibility, a recognized same-origin image, and the explicit permission record for each submitted image, including the aerial. Keep Google Street View as a panorama link for a person to open. If there is no licensed image or a link cannot be located on the outlined parcel, record what the field visitor should photograph or verify.
