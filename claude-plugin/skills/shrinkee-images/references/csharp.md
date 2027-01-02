# C# (ASP.NET)

## Install

```bash
dotnet new console -o app && cd app
dotnet add package Shrinkee
```

## An upload handler

In a new project: `dotnet new web -o app && cd app && dotnet add package Shrinkee`

A minimal example: before it is public, require a sign-in or add rate limiting, and limit how many uploads run at once.

```csharp
using Shrinkee;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(kestrel => kestrel.Limits.MaxRequestBodySize = 51 * 1024 * 1024);
builder.Services.AddSingleton(new ShrinkeeClient(builder.Configuration["SHRINKEE_API_KEY"] ?? ""));
var app = builder.Build();
app.MapPost("/upload", async (IFormFile image, ShrinkeeClient client, ILogger<Program> logger) =>
{
    await using var stream = image.OpenReadStream();
    try
    {
        var file = new FileInput { Stream = stream };
        var result = await client.OptimizeAsync(file, new ProcessOptions { Format = "webp" });
        return Results.File(result.Data, result.ContentType);
    }
    catch (ShrinkeeException error)
    {
        logger.LogError(error, "{Status} {Code}", error.Status, error.Code);
        var status = error.Status is 413 or 422 ? error.Status : 502;
        return Results.Json(new { error = "The image could not be processed" }, statusCode: status);
    }
}).DisableAntiforgery();
app.Run();
```

## A thumbnail or another size

`resize` takes a width, a height or both. With one of them the proportions stay:

```csharp
var file = new FileInput { Path = "photo.jpg" };
var result = await client.ResizeAsync(file, new ResizeOptions { Width = 400, Height = 400, Format = "webp" });
await File.WriteAllBytesAsync("thumb.webp", result.Data);
```

## When nothing can be gained

The original comes back and is not charged:

```csharp
var result = await client.OptimizeAsync(new FileInput { Path = "logo.png" });
if (result.OriginalKept)
{
    Console.WriteLine("Already as small as it gets, not billed");
}
else
{
    await File.WriteAllBytesAsync("logo.png", result.Data);
}
```

## Errors

```csharp
try
{
    await client.OptimizeAsync(new FileInput { Path = "photo.jpg" }, new ProcessOptions { Format = "webp" });
}
catch (ShrinkeeException error) when (error.Status == 402)
{
    Console.Error.WriteLine("API billing or a card is needed: https://shrinkee.com/dashboard/billing");
}
catch (ShrinkeeException error)
{
    Console.Error.WriteLine($"{error.Status} {error.Code}: {error.Message} (request {error.RequestId})");
}
```
