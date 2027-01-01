# Java (Spring, ...)

## Install

The package comes from [JitPack](https://jitpack.io), so add its repository too. Maven (`pom.xml`):

```xml
<properties>
  <maven.compiler.release>11</maven.compiler.release>
</properties>

<repositories>
  <repository>
    <id>jitpack.io</id>
    <url>https://jitpack.io</url>
  </repository>
</repositories>

<dependencies>
  <dependency>
    <groupId>com.shrinkee</groupId>
    <artifactId>shrinkee-java</artifactId>
    <version>1.0.0</version>
  </dependency>
</dependencies>
```

Gradle (`settings.gradle.kts`, then `build.gradle.kts`):

```kotlin
dependencyResolutionManagement {
    repositories {
        mavenCentral()
        maven("https://jitpack.io") {
            content { includeGroup("com.shrinkee") }
        }
    }
}
```

```kotlin
plugins {
    application
}

application {
    mainClass = "Quickstart"
}

dependencies {
    implementation("com.shrinkee:shrinkee-java:1.0.0")
}
```

## An upload handler

Add `org.springframework.boot:spring-boot-starter-web` to your project ([start.spring.io](https://start.spring.io) sets one up).

A minimal example: before it is public, require a sign-in or add rate limiting, and limit how many uploads run at once.

```java
// A Spring Boot controller: put it next to your application class.
import com.shrinkee.ImageResult;
import com.shrinkee.Input;
import com.shrinkee.ProcessOptions;
import com.shrinkee.ShrinkeeApiException;
import com.shrinkee.ShrinkeeClient;
import java.io.IOException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

@RestController
public class UploadController {
    private static final Logger log = LoggerFactory.getLogger(UploadController.class);
    private final ShrinkeeClient client = ShrinkeeClient.create(System.getenv("SHRINKEE_API_KEY"));

    @PostMapping("/upload")
    public ResponseEntity<byte[]> upload(@RequestParam("image") MultipartFile image) throws IOException {
        try {
            ProcessOptions options = ProcessOptions.builder().format("webp").build();
            ImageResult result = client.optimize(Input.stream(image.getInputStream(), "upload"), options);
            return ResponseEntity.ok()
                    .contentType(MediaType.parseMediaType(result.getContentType()))
                    .body(result.getData());
        } catch (ShrinkeeApiException error) {
            log.error("{} {}: {}", error.getStatus(), error.getCode(), error.getMessage());
            boolean badImage = error.getStatus() == 413 || error.getStatus() == 422;
            return ResponseEntity.status(badImage ? error.getStatus() : 502).build();
        }
    }
}
```

## A thumbnail or another size

`resize` takes a width, a height or both. With one of them the proportions stay:

```java
ResizeOptions options = ResizeOptions.builder().width(400).height(400).format("webp").build();
ImageResult result = client.resize(Input.path(Path.of("photo.jpg")), options);
Files.write(Path.of("thumb.webp"), result.getData());
```

## When nothing can be gained

The original comes back and is not charged:

```java
ImageResult result = client.optimize(Path.of("logo.png"));
if (result.isOriginalKept()) {
    System.out.println("Already as small as it gets, not billed");
} else {
    Files.write(Path.of("logo.png"), result.getData());
}
```

## Errors

```java
try {
    client.optimize(Path.of("photo.jpg"));
} catch (ShrinkeeApiException error) {
    if (error.getStatus() == 402) {
        System.err.println("Check the API plan and the card: https://shrinkee.com/dashboard/billing");
    } else {
        System.err.printf("%d %s: %s (request %s)%n",
                error.getStatus(), error.getCode(), error.getMessage(), error.getRequestId().orElse("none"));
    }
}
```
