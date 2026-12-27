FROM maven:3.9-eclipse-temurin-17 AS provider
WORKDIR /build
COPY identity-provider/pom.xml ./pom.xml
COPY identity-provider/src ./src
RUN --mount=type=cache,target=/root/.m2 mvn -B -q package

FROM quay.io/keycloak/keycloak:26.3
COPY --from=provider /build/target/account-self-service-1.0.0.jar /opt/keycloak/providers/bosstodo-account.jar
COPY docker/themes/bosstodo /opt/keycloak/themes/bosstodo
