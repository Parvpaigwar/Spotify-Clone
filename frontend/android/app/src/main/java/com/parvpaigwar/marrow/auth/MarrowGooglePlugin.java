package com.parvpaigwar.marrow.auth;

import android.app.Activity;
import android.os.CancellationSignal;
import android.util.Log;
import androidx.core.content.ContextCompat;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

/**
 * "Continue with Google" for the Android app. Google Identity Services (the website's way) does not work inside a
 * WebView, so this runs Android's Credential Manager "Sign in with Google" (the button flow: the account picker
 * always shows, accounts can be added there) and hands the Google ID token to the JS side
 * (frontend/src/app/core/google-signin.ts), which sends it to the server (POST auth/google).
 *
 *   signIn({serverClientId}) → {idToken}
 *       serverClientId = the WEB OAuth client id, so the token's `aud` is the web client id (what the server checks).
 *       Google only answers if an ANDROID OAuth client exists in the same Google Cloud project for this package
 *       (com.parvpaigwar.marrow) and the SHA-1 of the key that signed the installed APK.
 *       errors: BAD_ARGS, NO_ACTIVITY, CANCELED (the listener closed the sheet), NO_ACCOUNT, NOT_CONFIGURED
 *       (package / SHA-1 not registered: Google answers "developer console is not set up correctly"), FAILED
 */
@CapacitorPlugin(name = "MarrowGoogle")
public class MarrowGooglePlugin extends Plugin {

    private static final String TAG = "MarrowGoogle";

    @PluginMethod
    public void signIn(final PluginCall call) {
        String serverClientId = call.getString("serverClientId", "");
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            call.reject("serverClientId is required", "BAD_ARGS");
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity", "NO_ACTIVITY");
            return;
        }
        GetSignInWithGoogleOption option = new GetSignInWithGoogleOption.Builder(serverClientId.trim()).build();
        GetCredentialRequest request = new GetCredentialRequest.Builder().addCredentialOption(option).build();
        CredentialManager manager = CredentialManager.create(activity);
        manager.getCredentialAsync(
            activity,
            request,
            new CancellationSignal(),
            ContextCompat.getMainExecutor(activity),
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(GetCredentialResponse response) {
                    handle(call, response);
                }

                @Override
                public void onError(GetCredentialException e) {
                    String msg = String.valueOf(e.getMessage());
                    Log.w(TAG, "sign-in failed: " + e.getClass().getSimpleName() + " " + msg);
                    if (e instanceof GetCredentialCancellationException) {
                        call.reject("Canceled", "CANCELED");
                    } else if (msg.contains("28444") || msg.toLowerCase().contains("developer console")) {
                        call.reject("Google sign-in is not set up for this app", "NOT_CONFIGURED");
                    } else if (e instanceof NoCredentialException) {
                        call.reject("No Google account", "NO_ACCOUNT");
                    } else {
                        call.reject(msg, "FAILED");
                    }
                }
            }
        );
    }

    private void handle(PluginCall call, GetCredentialResponse response) {
        Credential credential = response.getCredential();
        if (credential instanceof CustomCredential
            && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
            try {
                GoogleIdTokenCredential google = GoogleIdTokenCredential.createFrom(credential.getData());
                JSObject ret = new JSObject();
                ret.put("idToken", google.getIdToken());
                call.resolve(ret);
            } catch (Exception e) { // GoogleIdTokenParsingException
                Log.w(TAG, "bad Google credential", e);
                call.reject("Google sent an unreadable answer", "FAILED");
            }
            return;
        }
        call.reject("Unexpected credential type " + credential.getType(), "FAILED");
    }
}
