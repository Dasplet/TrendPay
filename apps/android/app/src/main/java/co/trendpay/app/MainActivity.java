package co.trendpay.app;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

/**
 * TrendPay: abre la web de TrendPay (https://trendpay.com.co) a pantalla completa, como una app.
 * Todo lo que se ve (saldo, ventas, cobros) viene del servidor en vivo; esta app no guarda datos propios.
 */
public class MainActivity extends Activity {
    private static final String URL_INICIAL = "https://trendpay.com.co";
    private static final int PEDIR_ARCHIVO = 1;
    private static final int PEDIR_CAMARA = 2;

    WebView web;
    ProgressBar progreso;
    ValueCallback<Uri[]> subida;
    PermissionRequest permisoPendiente;
    boolean falloLaCarga = false;

    @Override
    protected void onCreate(Bundle estado) {
        super.onCreate(estado);

        FrameLayout raiz = new FrameLayout(this);
        web = new WebView(this);
        raiz.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        progreso = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progreso.setMax(100);
        FrameLayout.LayoutParams barra = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 8);
        raiz.addView(progreso, barra);
        setContentView(raiz);

        WebSettings ajustes = web.getSettings();
        ajustes.setJavaScriptEnabled(true);
        ajustes.setDomStorageEnabled(true);
        ajustes.setDatabaseEnabled(true);
        ajustes.setMediaPlaybackRequiresUserGesture(false);
        ajustes.setAllowFileAccess(false);
        ajustes.setAllowContentAccess(true);
        ajustes.setLoadWithOverviewMode(true);
        // La página ya trae su propio modo claro y oscuro: Android no debe oscurecer a la fuerza el modo claro
        if (Build.VERSION.SDK_INT >= 29 && Build.VERSION.SDK_INT < 33) ajustes.setForceDark(WebSettings.FORCE_DARK_OFF);
        if (Build.VERSION.SDK_INT >= 33) ajustes.setAlgorithmicDarkeningAllowed(false); // Android 13+: mismo efecto, con la opción nueva
        ajustes.setUserAgentString(ajustes.getUserAgentString() + " TrendPayApp/1.0");

        CookieManager galletas = CookieManager.getInstance();
        galletas.setAcceptCookie(true);
        galletas.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new ClienteWeb(this));

        web.setWebChromeClient(new ClienteChrome(this));

        // Descargas (por ejemplo, reportes en Excel o PDF)
        web.setDownloadListener((url, agente, disposicion, tipo, tamano) -> {
            try {
                DownloadManager.Request pedido = new DownloadManager.Request(Uri.parse(url));
                pedido.addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url));
                pedido.addRequestHeader("User-Agent", agente);
                pedido.setMimeType(tipo);
                pedido.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                pedido.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, URLUtil.guessFileName(url, disposicion, tipo));
                ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(pedido);
                Toast.makeText(this, "Descargando…", Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                Toast.makeText(this, "No se pudo descargar el archivo", Toast.LENGTH_SHORT).show();
            }
        });

        if (estado != null) web.restoreState(estado); else web.loadUrl(URL_INICIAL);
    }

    // Clases con nombre estáticas: el compilador de dex del SDK falla con las clases internas no estáticas compiladas con JDK 21
    static class ClienteWeb extends WebViewClient {
        private final MainActivity a;
        ClienteWeb(MainActivity a) { this.a = a; }

            @Override
            public boolean shouldOverrideUrlLoading(WebView vista, WebResourceRequest pedido) {
                Uri uri = pedido.getUrl();
                String esquema = uri.getScheme() == null ? "" : uri.getScheme();
                if (esquema.equals("http") || esquema.equals("https")) return false; // todo lo web (incluido el banco de PSE) se queda dentro
                // tel:, mailto:, whatsapp:, intent: y similares se abren con la app que corresponda
                try {
                    a.startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(a, "No hay una app para abrir este enlace", Toast.LENGTH_SHORT).show();
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView vista, String url, Bitmap icono) {
                a.falloLaCarga = false;
                a.progreso.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView vista, String url) {
                a.progreso.setVisibility(View.GONE);
            }

            @Override
            public void onReceivedError(WebView vista, WebResourceRequest pedido, WebResourceError error) {
                if (!pedido.isForMainFrame() || a.falloLaCarga) return;
                a.falloLaCarga = true;
                vista.loadDataWithBaseURL(null, a.paginaSinConexion(), "text/html", "UTF-8", null);
            }
    }

    static class ClienteChrome extends WebChromeClient {
        private final MainActivity a;
        ClienteChrome(MainActivity a) { this.a = a; }

            @Override
            public void onProgressChanged(WebView vista, int avance) {
                a.progreso.setProgress(avance);
            }

            // Cámara (leer QR) y selección de archivos (documentos)
            @Override
            public void onPermissionRequest(final PermissionRequest pedido) {
                a.runOnUiThread(() -> {
                    boolean pideCamara = false;
                    for (String recurso : pedido.getResources()) {
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(recurso)) pideCamara = true;
                    }
                    if (!pideCamara) { pedido.deny(); return; }
                    if (a.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        pedido.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    } else {
                        a.permisoPendiente = pedido;
                        a.requestPermissions(new String[]{Manifest.permission.CAMERA}, PEDIR_CAMARA);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView vista, ValueCallback<Uri[]> callback, FileChooserParams parametros) {
                if (a.subida != null) a.subida.onReceiveValue(null);
                a.subida = callback;
                try {
                    a.startActivityForResult(parametros.createIntent(), PEDIR_ARCHIVO);
                } catch (ActivityNotFoundException e) {
                    a.subida = null;
                    Toast.makeText(a, "No se pudo abrir el selector de archivos", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
    }

    String paginaSinConexion() {
        return "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'></head>"
            + "<body style='background:#0e0e12;color:#fff;font-family:sans-serif;text-align:center;padding:48px 24px'>"
            + "<h2>Sin conexión</h2><p>No pudimos conectar con TrendPay. Revisa tu internet e inténtalo de nuevo.</p>"
            + "<button onclick=\"location.href='" + URL_INICIAL + "'\" style='background:#852EC7;color:#fff;border:0;border-radius:12px;padding:14px 28px;font-size:16px'>Reintentar</button>"
            + "</body></html>";
    }

    @Override
    protected void onSaveInstanceState(Bundle estado) {
        super.onSaveInstanceState(estado);
        web.saveState(estado);
    }

    @Override
    protected void onActivityResult(int codigo, int resultado, Intent datos) {
        if (codigo == PEDIR_ARCHIVO && subida != null) {
            subida.onReceiveValue(resultado == RESULT_OK ? WebChromeClient.FileChooserParams.parseResult(resultado, datos) : null);
            subida = null;
            return;
        }
        super.onActivityResult(codigo, resultado, datos);
    }

    @Override
    public void onRequestPermissionsResult(int codigo, String[] permisos, int[] resultados) {
        if (codigo == PEDIR_CAMARA && permisoPendiente != null) {
            boolean concedido = resultados.length > 0 && resultados[0] == PackageManager.PERMISSION_GRANTED;
            if (concedido) permisoPendiente.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE}); else permisoPendiente.deny();
            permisoPendiente = null;
        }
        super.onRequestPermissionsResult(codigo, permisos, resultados);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onPause() {
        web.onPause();
        CookieManager.getInstance().flush(); // la sesión no se pierde si el sistema cierra la app
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
