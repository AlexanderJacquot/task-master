package space.solarnexus.taskmaster.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import uniffi.taskmaster_mobile.InviteOffer
import uniffi.taskmaster_mobile.SyncStatus
import uniffi.taskmaster_mobile.SyncStep
import uniffi.taskmaster_mobile.TeamRole

class ConnectionTest {
    private fun status(
        step: SyncStep,
        error: String? = null,
    ) = SyncStatus(
        step = step,
        configured = true,
        url = "https://tasks.example.org",
        deviceName = "Pixel",
        auth = null,
        signedIn = true,
        serverEmpty = null,
        joined = true,
        syncing = false,
        lastSyncAt = 1,
        lastError = error,
        pending = 0u,
        clockWarning = false,
        update = null,
        teamName = "Platform",
        teamMember = "Ada",
        serverTeam = "Platform",
        notice = null,
    )

    @Test
    fun aRowNamesTheTeamOrTheServer() {
        val fine = status(SyncStep.SYNCING)
        assertEquals("Platform · up to date", fine.summary(team = true))
        // One's own tasks on a team's server are not the team's.
        assertEquals("https://tasks.example.org · up to date", fine.summary())
        assertEquals("Platform · last round failed", status(SyncStep.SYNCING, "down").summary(team = true))
        assertEquals("https://tasks.example.org · not on the team", status(SyncStep.NOT_ON_TEAM).summary(team = true))
        assertEquals("Not set up", status(SyncStep.ADDRESS).summary())
    }

    @Test
    fun anOfferSaysWhoInvitesWhomToWhat() {
        val offer =
            InviteOffer(
                server = "https://tasks.example.org",
                team = "Platform",
                invitedBy = "Ada",
                name = "Cy",
                role = TeamRole.MEMBER,
                expiresAt = 0,
                forDevice = false,
                deviceName = "Pixel",
            )
        assertEquals("Ada invites you to Platform as Cy.", offer.sentence())
        assertEquals("You are invited to Platform as Cy.", offer.copy(invitedBy = null).sentence())
        assertEquals("Adds this phone to Cy's devices in the team Platform.", offer.copy(forDevice = true).sentence())
    }
}
