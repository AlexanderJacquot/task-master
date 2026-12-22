package space.solarnexus.taskmaster

import uniffi.taskmaster_mobile.SignIn

/**
 * The OpenID sign-in across the trip to the browser: the core starts it, the provider's page
 * opens in a Custom Tab, and the provider sends the browser back to
 * `taskmaster://oidc/callback`, which Android hands to MainActivity (its intent filter).
 * Register that redirect with the provider, as for the iPhone (docs/ios-plan.md 4.1).
 */
object SignInFlow {
    const val REDIRECT = "taskmaster://oidc/callback"

    @Volatile
    private var pending: SignIn? = null

    /** Starts a sign-in (network); returns the page to open. */
    suspend fun begin(session: Session): String {
        val flow = session.io { signIn(REDIRECT) }
        pending?.close()
        pending = flow
        return flow.page()
    }

    /** Ends it with the URL the browser came back with (network). */
    suspend fun finish(
        session: Session,
        url: String,
    ) {
        val flow = pending ?: error("this sign-in was started before the app restarted: sign in again")
        val status = session.io { flow.finish(url) }
        pending = null
        flow.close()
        session.took(status)
    }
}
