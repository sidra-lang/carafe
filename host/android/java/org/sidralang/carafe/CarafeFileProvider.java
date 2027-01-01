package org.sidralang.carafe;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.pm.ProviderInfo;
import android.content.res.XmlResourceParser;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;

import org.xmlpull.v1.XmlPullParser;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Zero-dependency Android {@link ContentProvider} compatible with standard
 * {@code android.support.FILE_PROVIDER_PATHS} XML ({@code <cache-path>}, {@code <files-path>}).
 *
 * Exposes {@link #getUriForFile(Context, String, File)} with strict canonical-path containment
 * checks so every external {@code Intent} uses {@code content://} + {@code FLAG_GRANT_READ_URI_PERMISSION}
 * and never triggers {@code FileUriExposedException} on Android 7+.
 */
public class CarafeFileProvider extends ContentProvider {
    private static final String META_DATA_FILE_PROVIDER_PATHS = "android.support.FILE_PROVIDER_PATHS";
    private static final String[] COLUMNS = {
        OpenableColumns.DISPLAY_NAME,
        OpenableColumns.SIZE
    };

    private static final HashMap<String, PathStrategy> sCache = new HashMap<>();
    private PathStrategy strategy;

    private static final class PathStrategy {
        final String authority;
        final HashMap<String, File> roots = new HashMap<>();

        PathStrategy(String authority) {
            this.authority = authority;
        }

        void addRoot(String name, File root) throws IOException {
            if (name == null || name.isEmpty() || root == null) return;
            roots.put(name, root.getCanonicalFile());
        }

        Uri getUriForFile(File file) {
            String path;
            try {
                path = file.getCanonicalPath();
            } catch (IOException e) {
                throw new IllegalArgumentException("Failed to resolve canonical path for " + file, e);
            }
            Map.Entry<String, File> mostSpecific = null;
            for (Map.Entry<String, File> root : roots.entrySet()) {
                String rootPath = root.getValue().getPath();
                if (isPathUnderRoot(path, rootPath)
                    && (mostSpecific == null || rootPath.length() > mostSpecific.getValue().getPath().length())) {
                    mostSpecific = root;
                }
            }
            if (mostSpecific == null) {
                throw new IllegalArgumentException("Configured file_paths roots do not contain: " + path);
            }
            String rootPath = mostSpecific.getValue().getPath();
            String rel;
            if (path.length() == rootPath.length()) {
                rel = "";
            } else if (rootPath.endsWith("/")) {
                rel = path.substring(rootPath.length());
            } else {
                rel = path.substring(rootPath.length() + 1);
            }
            String encoded = Uri.encode(mostSpecific.getKey()) + "/" + Uri.encode(rel, "/");
            return new Uri.Builder()
                .scheme("content")
                .authority(authority)
                .encodedPath(encoded)
                .build();
        }

        File getFileForUri(Uri uri) {
            String path = uri.getEncodedPath();
            if (path == null || path.length() < 2) {
                throw new IllegalArgumentException("Invalid file provider URI: " + uri);
            }
            int splitIndex = path.indexOf('/', 1);
            if (splitIndex <= 1) {
                throw new IllegalArgumentException("Missing root segment in URI: " + uri);
            }
            String tag = Uri.decode(path.substring(1, splitIndex));
            String rel = Uri.decode(path.substring(splitIndex + 1));
            File root = roots.get(tag);
            if (root == null) {
                throw new IllegalArgumentException("Unknown root tag: " + tag);
            }
            File file = new File(root, rel);
            try {
                file = file.getCanonicalFile();
            } catch (IOException e) {
                throw new IllegalArgumentException("Failed to resolve canonical path for " + file, e);
            }
            if (!isPathUnderRoot(file.getPath(), root.getPath())) {
                throw new SecurityException("Resolved path jumped beyond configured root");
            }
            return file;
        }

        private static boolean isPathUnderRoot(String path, String rootPath) {
            if (path.equals(rootPath)) return true;
            if (rootPath.endsWith("/")) return path.startsWith(rootPath);
            return path.startsWith(rootPath + "/");
        }
    }

    public static Uri getUriForFile(Context context, String authority, File file) {
        if (context == null || authority == null || authority.isEmpty() || file == null) {
            throw new IllegalArgumentException("context, authority, and file must be non-null");
        }
        PathStrategy strat = getPathStrategy(context, authority);
        return strat.getUriForFile(file);
    }

    public static String guessMimeType(File file) {
        if (file == null) return "application/octet-stream";
        String name = file.getName();
        int dot = name.lastIndexOf('.');
        if (dot > 0 && dot + 1 < name.length()) {
            String ext = name.substring(dot + 1).toLowerCase(Locale.US);
            switch (ext) {
                case "png": return "image/png";
                case "jpg":
                case "jpeg": return "image/jpeg";
                case "gif": return "image/gif";
                case "webp": return "image/webp";
                case "svg": return "image/svg+xml";
                case "heic": return "image/heic";
                case "mp4":
                case "m4v": return "video/mp4";
                case "mov": return "video/quicktime";
                case "webm": return "video/webm";
                case "mkv": return "video/x-matroska";
                case "mp3": return "audio/mpeg";
                case "m4a": return "audio/mp4";
                case "wav": return "audio/wav";
                case "ogg": return "audio/ogg";
                case "pdf": return "application/pdf";
                case "json": return "application/json";
                case "md": return "text/markdown";
                case "txt":
                case "log": return "text/plain";
                case "csv": return "text/csv";
                case "zip": return "application/zip";
                default: {
                    String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                    if (mapped != null && !mapped.isEmpty()) return mapped;
                }
            }
        }
        return "application/octet-stream";
    }

    private static PathStrategy getPathStrategy(Context context, String authority) {
        synchronized (sCache) {
            PathStrategy strat = sCache.get(authority);
            if (strat == null) {
                try {
                    strat = parsePathStrategy(context.getApplicationContext(), authority);
                } catch (Exception e) {
                    throw new IllegalArgumentException(
                        "Failed to parse " + META_DATA_FILE_PROVIDER_PATHS + " for " + authority, e
                    );
                }
                sCache.put(authority, strat);
            }
            return strat;
        }
    }

    private static PathStrategy parsePathStrategy(Context context, String authority) throws Exception {
        PathStrategy strat = new PathStrategy(authority);
        PackageManager pm = context.getPackageManager();
        ProviderInfo info = pm.resolveContentProvider(authority, PackageManager.GET_META_DATA);
        if (info == null) {
            throw new IllegalArgumentException("Couldn't find meta-data for provider with authority " + authority);
        }
        XmlResourceParser in = info.loadXmlMetaData(pm, META_DATA_FILE_PROVIDER_PATHS);
        if (in == null) {
            throw new IllegalArgumentException("Missing " + META_DATA_FILE_PROVIDER_PATHS + " meta-data");
        }
        try {
            int type;
            while ((type = in.next()) != XmlPullParser.END_DOCUMENT) {
                if (type != XmlPullParser.START_TAG) continue;
                String tag = in.getName();
                String name = in.getAttributeValue(null, "name");
                String path = in.getAttributeValue(null, "path");
                File target = null;
                if ("cache-path".equals(tag)) {
                    target = context.getCacheDir();
                } else if ("files-path".equals(tag)) {
                    target = context.getFilesDir();
                } else if ("external-cache-path".equals(tag)) {
                    target = context.getExternalCacheDir();
                } else if ("external-files-path".equals(tag)) {
                    target = context.getExternalFilesDir(null);
                }
                if (target != null && name != null && !name.isEmpty()) {
                    File resolved = (path == null || path.isEmpty() || ".".equals(path))
                        ? target
                        : new File(target, path);
                    strat.addRoot(name, resolved);
                }
            }
        } finally {
            in.close();
        }
        return strat;
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public void attachInfo(Context context, ProviderInfo info) {
        super.attachInfo(context, info);
        if (info.exported) {
            throw new SecurityException("CarafeFileProvider must not be exported");
        }
        if (!info.grantUriPermissions) {
            throw new SecurityException("CarafeFileProvider must grant uri permissions");
        }
        strategy = getPathStrategy(context, info.authority);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File file = strategy.getFileForUri(uri);
        String[] cols = (projection != null && projection.length > 0) ? projection : COLUMNS;
        String[] outCols = new String[cols.length];
        Object[] outVals = new Object[cols.length];
        int i = 0;
        for (String col : cols) {
            if (OpenableColumns.DISPLAY_NAME.equals(col)) {
                outCols[i] = OpenableColumns.DISPLAY_NAME;
                outVals[i++] = file.getName();
            } else if (OpenableColumns.SIZE.equals(col)) {
                outCols[i] = OpenableColumns.SIZE;
                outVals[i++] = Long.valueOf(file.length());
            }
        }
        String[] trimmedCols = new String[i];
        Object[] trimmedVals = new Object[i];
        System.arraycopy(outCols, 0, trimmedCols, 0, i);
        System.arraycopy(outVals, 0, trimmedVals, 0, i);
        MatrixCursor cursor = new MatrixCursor(trimmedCols, 1);
        cursor.addRow(trimmedVals);
        return cursor;
    }

    @Override
    public String getType(Uri uri) {
        File file = strategy.getFileForUri(uri);
        return guessMimeType(file);
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("No external inserts");
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("No external updates");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("No external deletes");
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (mode != null && !"r".equals(mode)) {
            throw new SecurityException("Read-only provider: mode '" + mode + "' disallowed");
        }
        File file = strategy.getFileForUri(uri);
        if (!file.exists() || !file.isFile()) {
            throw new FileNotFoundException("File not found: " + uri);
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }
}
