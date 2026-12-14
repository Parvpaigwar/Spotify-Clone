package com.parvpaigwar.marrow.localmusic;

import android.graphics.Bitmap;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/**
 * The WebView client while MarrowLocalMusic is loaded: answers /_marrow_local_/… itself (LocalMusicRoutes) and hands
 * EVERY other call to the client that was there before (Capacitor's BridgeWebViewClient, or another plugin's client
 * that wrapped it the same way), so Capacitor's local server, navigation rules and WebView listeners keep working
 * exactly as before. Only the methods BridgeWebViewClient overrides are forwarded; super is never called here (the
 * previous client calls its own super), so nothing runs twice.
 */
class LocalMusicWebViewClient extends BridgeWebViewClient {

    private final BridgeWebViewClient previous;
    private final LocalMusicRoutes routes;

    LocalMusicWebViewClient(Bridge bridge, BridgeWebViewClient previous, LocalMusicRoutes routes) {
        super(bridge);
        this.previous = previous != null ? previous : new BridgeWebViewClient(bridge);
        this.routes = routes;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        WebResourceResponse mine = routes.handle(request);
        return mine != null ? mine : previous.shouldInterceptRequest(view, request);
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return previous.shouldOverrideUrlLoading(view, request);
    }

    @Deprecated
    @Override
    public boolean shouldOverrideUrlLoading(WebView view, String url) {
        return previous.shouldOverrideUrlLoading(view, url);
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        previous.onPageFinished(view, url);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        previous.onReceivedError(view, request, error);
    }

    @Override
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
        previous.onPageStarted(view, url, favicon);
    }

    @Override
    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
        previous.onReceivedHttpError(view, request, errorResponse);
    }

    @Override
    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        return previous.onRenderProcessGone(view, detail);
    }
}
