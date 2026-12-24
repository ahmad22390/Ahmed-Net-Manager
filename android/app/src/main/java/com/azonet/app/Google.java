package com.azonet.app;

import android.app.Activity;
import android.os.CancellationSignal;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.util.concurrent.Executors;

/** نافذة «الدخول بحساب كوكل» الرسمية من Credential Manager */
final class Google {
    interface Done { void run(String token, String error); }

    static void signIn(Activity a, String clientId, Done done) {
        if (clientId == null || clientId.isEmpty()) { done.run(null, "الدخول بكوكل مو مفعّل بعد"); return; }
        try {
            GetSignInWithGoogleOption opt = new GetSignInWithGoogleOption.Builder(clientId).build();
            GetCredentialRequest req = new GetCredentialRequest.Builder().addCredentialOption(opt).build();
            CredentialManager.create(a).getCredentialAsync(a, req, new CancellationSignal(), Executors.newSingleThreadExecutor(),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse r) {
                        Credential c = r.getCredential();
                        if (c instanceof CustomCredential && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(c.getType())) {
                            try { done.run(GoogleIdTokenCredential.createFrom(c.getData()).getIdToken(), null); }
                            catch (Exception e) { done.run(null, "ما وصل حساب كوكل"); }
                        } else done.run(null, "ما وصل حساب كوكل");
                    }
                    @Override public void onError(GetCredentialException e) {
                        done.run(null, e instanceof GetCredentialCancellationException ? "cancel:" + e.getMessage() : "تعذر الدخول بكوكل (" + e.getType() + "): " + e.getMessage());
                    }
                });
        } catch (Throwable e) { done.run(null, "تعذر الدخول بكوكل"); }
    }
}
