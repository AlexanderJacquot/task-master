package space.solarnexus.taskmaster

import uniffi.taskmaster_mobile.SignIn
import uniffi.taskmaster_mobile.SyncSpace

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

    /** The connection being signed in: the screen to come back to. */
    val space: SyncSpace
        get() = pending?.space() ?: SyncSpace.PERSONAL

    /** Starts a sign-in to the server of [space] (network); returns the page to open. */
    suspend fun begin(
        session: Session,
        space: SyncSpace,
    ): String {
        val flow = session.io { signIn(space, REDIRECT) }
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
        val space = flow.space()
        val status = session.io { flow.finish(url) }
        pending = null
        flow.close()
        session.took(space, status)
    }
}
