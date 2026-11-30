package com.parvpaigwar.marrow.updates;

import androidx.core.content.FileProvider;

/**
 * FileProvider for downloaded update APKs only (authority ${applicationId}.updates, paths in res/xml/update_paths.xml).
 * A subclass so it can sit next to Capacitor's own androidx FileProvider (${applicationId}.fileprovider) in the
 * manifest: two providers with the same class name would clash in the manifest merger.
 */
public class UpdateFileProvider extends FileProvider {}
