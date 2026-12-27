package com.bosstodo.identity;

import java.util.Map;
import java.util.Objects;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import org.keycloak.events.EventBuilder;
import org.keycloak.events.EventType;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.ModelException;
import org.keycloak.models.UserCredentialModel;
import org.keycloak.models.UserModel;
import org.keycloak.services.managers.AppAuthManager;
import org.keycloak.services.managers.AuthenticationManager;
import org.keycloak.services.managers.BruteForceProtector;

@Produces(MediaType.APPLICATION_JSON)
@Consumes(MediaType.APPLICATION_JSON)
public final class AccountResource {
    private final KeycloakSession session;

    public AccountResource(KeycloakSession session) { this.session = session; }

    private WebApplicationException failure(int status, String code, String message) {
        return new WebApplicationException(Response.status(status).entity(Map.of("code", code, "message", message)).build());
    }

    private AuthenticationManager.AuthResult identity() {
        var realm = session.getContext().getRealm();
        boolean adminRealm = "bosstodo-admin".equals(realm.getName());
        String expectedAudience = adminRealm ? "bosstodo-admin" : "bosstodo-cloud";
        String expectedClient = adminRealm ? "bosstodo-admin" : "bosstodo-desktop";
        AuthenticationManager.AuthResult auth = new AppAuthManager.BearerTokenAuthenticator(session)
            .setAudience(expectedAudience).authenticate();
        if (auth == null || auth.getSession() == null || !auth.getUser().isEnabled()) {
            throw failure(401, "IDENTITY_SESSION_REQUIRED", "登录已失效，请重新登录");
        }
        if (!expectedClient.equals(auth.getClient().getClientId())) {
            throw failure(403, "IDENTITY_CLIENT_REQUIRED", "当前身份无权管理此账号资料");
        }
        return auth;
    }

    private void checkPassword(AuthenticationManager.AuthResult auth, String password) {
        UserModel user = auth.getUser();
        BruteForceProtector protector = session.getProvider(BruteForceProtector.class);
        var realm = session.getContext().getRealm();
        if (realm.isBruteForceProtected() && protector.isTemporarilyDisabled(session, realm, user)) {
            throw failure(429, "PASSWORD_RATE_LIMIT", "尝试过于频繁，请稍后再试");
        }
        if (password == null || password.length() > 128 || !user.credentialManager().isValid(UserCredentialModel.password(password))) {
            if (realm.isBruteForceProtected()) protector.failedLogin(realm, user, session.getContext().getConnection(),
                session.getContext().getUri());
            throw failure(400, "CURRENT_PASSWORD_INVALID", "当前密码不正确");
        }
        if (realm.isBruteForceProtected()) protector.successfulLogin(realm, user, session.getContext().getConnection(),
            session.getContext().getUri());
    }

    @GET
    public Map<String, Object> profile() {
        UserModel user = identity().getUser();
        return Map.of("username", user.getUsername(), "email", Objects.requireNonNullElse(user.getEmail(), ""), "emailVerified", user.isEmailVerified());
    }

    public static final class PasswordInput {
        public String currentPassword;
        public String newPassword;
        public String confirmation;
    }

    @POST
    @Path("password")
    public Response password(PasswordInput input) {
        var auth = identity();
        if (input == null || input.newPassword == null || input.newPassword.length() < 8 || input.newPassword.length() > 128
            || !input.newPassword.equals(input.confirmation)) {
            throw failure(400, "INVALID_PASSWORD", "新密码长度应为8到128位，且两次输入一致");
        }
        checkPassword(auth, input.currentPassword);
        try {
            boolean updated = auth.getUser().credentialManager().updateCredential(UserCredentialModel.password(input.newPassword, false));
            if (!updated) throw failure(400, "PASSWORD_UPDATE_FAILED", "密码更新失败，请稍后重试");
        } catch (ModelException | IllegalStateException error) {
            throw failure(400, "PASSWORD_POLICY", "新密码不符合密码策略，请使用更复杂且未使用过的密码");
        }
        auth.getUser().removeRequiredAction(UserModel.RequiredAction.UPDATE_PASSWORD);
        new EventBuilder(session.getContext().getRealm(), session, session.getContext().getConnection())
            .event(EventType.UPDATE_PASSWORD).client(auth.getClient()).user(auth.getUser()).session(auth.getSession()).success();
        return Response.noContent().build();
    }

    public static final class EmailInput {
        public String email;
        public String currentPassword;
    }

    @POST
    @Path("email")
    public Response email(EmailInput input) {
        var auth = identity();
        if (input == null || input.email == null || input.email.length() > 254 || !input.email.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+")) {
            throw failure(400, "INVALID_EMAIL", "请输入有效的邮箱地址");
        }
        checkPassword(auth, input.currentPassword);
        var realm = session.getContext().getRealm();
        UserModel existing = session.users().getUserByEmail(realm, input.email);
        if (existing != null && !existing.getId().equals(auth.getUser().getId())) {
            throw failure(409, "EMAIL_ALREADY_USED", "该邮箱已被另一个账号使用");
        }
        auth.getUser().setEmail(input.email);
        auth.getUser().setEmailVerified(false);
        if (realm.isVerifyEmail()) auth.getUser().addRequiredAction(UserModel.RequiredAction.VERIFY_EMAIL);
        new EventBuilder(realm, session, session.getContext().getConnection())
            .event(EventType.UPDATE_EMAIL).client(auth.getClient()).user(auth.getUser()).session(auth.getSession()).success();
        return Response.noContent().build();
    }
}
