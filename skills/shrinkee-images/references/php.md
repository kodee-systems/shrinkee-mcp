# PHP (Laravel, ...)

## Install

```bash
composer require shrinkee/shrinkee-php
```

The example is for Laravel. Add `'shrinkee' => ['key' => env('SHRINKEE_API_KEY')]` to `config/services.php`. Validate with `file` and `mimes`, not with the `image` rule, which rejects the HEIC photos of iPhones.

## An upload handler

A minimal example: before it is public, require a sign-in or add rate limiting, and limit how many uploads run at once.

```php
<?php

// Laravel: put it in routes/web.php.
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Shrinkee\ShrinkeeApiException;
use Shrinkee\ShrinkeeClient;

Route::post('/upload', function (Request $request) {
    $request->validate(['image' => 'required|file|max:51200']);
    $client = new ShrinkeeClient(config('services.shrinkee.key'));

    try {
        $result = $client->optimize($request->file('image')->getRealPath(), format: 'webp');
    } catch (ShrinkeeApiException $error) {
        report($error);
        $status = in_array($error->status, [413, 422], true) ? $error->status : 502;

        return response()->json(['error' => 'The image could not be processed'], $status);
    }

    return response($result->data)->header('Content-Type', $result->contentType);
});
```

## A thumbnail or another size

`resize` takes a width, a height or both. With one of them the proportions stay:

```php
$result = $client->resize('photo.jpg', width: 400, height: 400, format: 'webp');
file_put_contents('thumb.webp', $result->data);
```

## When nothing can be gained

The original comes back and is not charged:

```php
$result = $client->optimize('logo.png');
if ($result->originalKept) {
    echo "Already as small as it gets, not billed\n";
} else {
    file_put_contents('logo.png', $result->data);
}
```

## Errors

```php
use Shrinkee\ShrinkeeApiException;

try {
    $client->optimize('photo.jpg', format: 'webp');
} catch (ShrinkeeApiException $error) {
    if ($error->status === 402) {
        echo "API billing or a card is needed: https://shrinkee.com/dashboard/billing\n";
    } else {
        echo "{$error->status} {$error->errorCode}: {$error->getMessage()} (request {$error->requestId})\n";
    }
}
```
