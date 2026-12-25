SELECT substr(ref, 9) AS session, clicked_at, json_object('session', substr(ref, 9)) AS props
FROM ui_ref_clicks WHERE ref LIKE 'session:%'
