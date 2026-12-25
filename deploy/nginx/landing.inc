# Only in the dedicated godcrm.ai HTTPS server. Leave /welcome on the CRM proxy.
location = / {
    root /srv/godcrm/landing;
    open_file_cache off;
    expires -1;
    etag off;
    if_modified_since off;
    try_files /current/index.html /welcome$is_args$args;
}

location ^~ /_landing/ {
    root /srv/godcrm/landing;
    if ($uri !~ "^/_landing/[a-f0-9]{40}/assets/[A-Za-z0-9._-]+$") { return 404; }
    try_files $uri =404;
    expires 1y;
}
